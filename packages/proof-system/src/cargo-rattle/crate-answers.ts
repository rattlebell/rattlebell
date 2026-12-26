import type { ChildProcessEnd } from '@rattlebell/child-process/child-process';
import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Integrity } from '@rattlebell/contract/versions';

import type { CrateAnswer, ProofCrate, SourceError } from '../proof-system.ts';
import type { CheckReport } from './check-report.ts';
import type { ProofRecord } from './proof-record.ts';
import type { CrateFindings, ProveEnd, ProveReport } from './prove-report.ts';
import type { ToolProject } from './tool-project.ts';

import { formatChildProcessOutcome } from '@rattlebell/child-process/child-process';
import { buildNoVerdictAnswer, cutMessage, toReportedNames } from '@rattlebell/contract/reported-text';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import { readCheckErrors } from './check-report.ts';
import { listUnsupportedSettings } from './tool-project.ts';

// The name in an answer for a file that include_str! or include_bytes! takes into the code.
const INCLUDE_SETTING_NAME = 'include';

const buildSourceRejectedAnswer = (error: Pick<SourceError, 'message' | 'place'>): CheckAnswer =>
{
  return {
    state: 'refused',
    cause: { kind: 'source-rejected', message: cutMessage(error.message), place: error.place },
  };
};

type AnsweredCrate = {
  crate: ProofCrate;
  answer: CheckAnswer;
};

// What a crate that depends on the answered one takes over from it: the package that failed itself, however far below.
const findInheritedAnswer = (below: AnsweredCrate): CheckAnswer | null =>
{
  const answer = below.answer;

  switch (answer.state)
  {
    case 'refused':
      return {
        state: 'refused',
        cause: answer.cause.kind === 'dependency-refused'
          ? answer.cause
          : { kind: 'dependency-refused', name: below.crate.name, version: below.crate.version },
      };
    case 'uncheckable':
      return {
        state: 'uncheckable',
        cause: answer.cause.kind === 'dependency-uncheckable'
          ? answer.cause
          : { kind: 'dependency-uncheckable', name: below.crate.name, version: below.crate.version },
      };
    case 'accepted':
    case 'undecided':
      return null;
  }
};

// Fills in the crates without an answer of their own: a refusal below counts before a crate below that cannot be
// checked, and a crate no cause reaches stays undecided, since the run proved it as a part of no program.
const completeCrateAnswers = (params: {
  crates: ProofCrate[];
  ownAnswers: Map<PackageName, CheckAnswer>;
  undecidedMessage: string;
}): CrateAnswer[] =>
{
  const answeredByName = new Map<PackageName, AnsweredCrate>();

  for (const crate of params.crates)
  {
    const inheritedAnswers = crate.dependencyNames
      .map((name) => answeredByName.get(name))
      .filter((below) => below !== undefined)
      .map(findInheritedAnswer)
      .filter((answer) => answer !== null);
    const answer = params.ownAnswers.get(crate.name)
      ?? inheritedAnswers.find((inherited) => inherited.state === 'refused')
      ?? inheritedAnswers[0]
      ?? buildNoVerdictAnswer(params.undecidedMessage);

    answeredByName.set(crate.name, { crate: crate, answer: answer });
  }

  return [...answeredByName.values()].map((answered) =>
  {
    return { name: answered.crate.name, version: answered.crate.version, answer: answered.answer };
  });
};

const answerEachCrate = (crates: ProofCrate[], answer: CheckAnswer): CrateAnswer[] =>
{
  return crates.map((crate) =>
  {
    return { name: crate.name, version: crate.version, answer: answer };
  });
};

// The answers where a crate declares a setting the tool stops on, so no proof runs; null where none does.
export const findUnsupportedCrateAnswers = (crates: ProofCrate[]): CrateAnswer[] | null =>
{
  const ownAnswers = new Map<PackageName, CheckAnswer>();

  for (const crate of crates)
  {
    const settings = listUnsupportedSettings(crate);

    if (settings.length > 0)
    {
      ownAnswers.set(crate.name, {
        state: 'uncheckable',
        cause: { kind: 'setting-unsupported', settings: settings },
      });
    }
  }

  if (ownAnswers.size === 0)
  {
    return null;
  }

  return completeCrateAnswers({
    crates: crates,
    ownAnswers: ownAnswers,
    undecidedMessage: 'no proof ran, since another package of the project declares a setting the tool does not check',
  });
};

// The answers where the tool would read no crate for the errors, so no proof runs.
export const buildRejectedCrateAnswers = (crates: ProofCrate[], errors: SourceError[]): CrateAnswer[] =>
{
  const ownAnswers = new Map<PackageName, CheckAnswer>();

  // The first error of a crate is its cause, so it is set last.
  for (const error of errors.toReversed())
  {
    ownAnswers.set(error.crateName, buildSourceRejectedAnswer(error));
  }

  return completeCrateAnswers({
    crates: crates,
    ownAnswers: ownAnswers,
    undecidedMessage: 'no proof ran, since the sources of another package of the project are refused',
  });
};

type ProofEndTimedOut = {
  kind: 'timed-out';
  timeoutSeconds: number;
};

type ProofEndNoVerdict = {
  kind: 'no-verdict';
  message: string;
};

type ProofEndProved = {
  kind: 'proved';
  end: ProveEnd;
};

type ProofEndRefused = {
  kind: 'refused';
};

type ProofEnd = ProofEndTimedOut | ProofEndNoVerdict | ProofEndProved | ProofEndRefused;

export type ProveRun = {
  toolProject: ToolProject;
  end: ChildProcessEnd;
  timeoutSeconds: number | null;
  report: ProveReport;
  // Of the check that ran after a proof that could not read an included file; null where the proof read each.
  checkReport: CheckReport | null;
  // Fails with the cause for which the record cannot be read.
  record: Result<ProofRecord, string>;
  // The last line the tool wrote to stderr; null for none.
  lastErrorLine: string | null;
};

// The bound the tool sets itself on each step.
const TOOL_STEP_TIMEOUT_SECONDS = 60 * 60;
// How the tool exits on a refusal. Under the verdict refused it also exits otherwise, such as at a limit of the compiler
// or on a crash of it, which says nothing about the project.
const REFUSED_EXIT_STATUS = 101;

const buildNoVerdictEnd = (message: string): ProofEndNoVerdict =>
{
  return { kind: 'no-verdict', message: message };
};

// The crates of the record must be those of the project, so a crate the tool skipped never reads as proved.
const findRecordFault = (toolProject: ToolProject, record: Result<ProofRecord, string>): string | null =>
{
  if (!record.success)
  {
    return record.error;
  }

  const [program, ...otherPrograms] = record.value.programs;

  if (program === undefined || otherPrograms.length > 0 || program.name !== toolProject.programName)
  {
    return `the record of the proof is not of the one program ${toolProject.programName}`;
  }

  const expectedNames = new Set<string>([...toolProject.crates.map((crate) => crate.name), toolProject.programName]);
  const provedNames = new Set(program.crateNames);
  const missingNames = [...expectedNames.difference(provedNames)];
  const foreignNames = [...provedNames.difference(expectedNames)];

  if (missingNames.length > 0)
  {
    return `the record of the proof lacks ${missingNames.join(', ')}`;
  }

  if (foreignNames.length > 0)
  {
    return `the record of the proof holds ${foreignNames.join(', ')}, none of the project`;
  }

  return null;
};

const readProvedEnd = (run: ProveRun, end: ProveEnd): ProofEndNoVerdict | ProofEndProved =>
{
  if (end.exitStatus !== 0 || run.report.findings.crates.size > 0)
  {
    return buildNoVerdictEnd('cargo-rattle says proved, but not without a goal or an error');
  }

  if (end.aloneCrateNames.length > 0)
  {
    const aloneNames = end.aloneCrateNames.join(', ');

    return buildNoVerdictEnd(
      `cargo-rattle proved ${aloneNames} alone, not as a part of the program ${run.toolProject.programName}`,
    );
  }

  const recordFault = findRecordFault(run.toolProject, run.record);

  return recordFault === null
    ? { kind: 'proved', end: end }
    : buildNoVerdictEnd(`cargo-rattle says proved, but ${recordFault}`);
};

const readProofEnd = (run: ProveRun): ProofEnd =>
{
  if (run.end.kind === 'timed-out')
  {
    if (run.timeoutSeconds === null)
    {
      throw new Error('A run without a timeout ended at one.');
    }

    return { kind: 'timed-out', timeoutSeconds: run.timeoutSeconds };
  }

  const endText = `cargo-rattle ${formatChildProcessOutcome(run.end)}`;
  const report = run.report;

  if (report.unreadableCause !== null)
  {
    return buildNoVerdictEnd(`the output of cargo-rattle cannot be read: ${report.unreadableCause}`);
  }

  if (report.end === null)
  {
    return buildNoVerdictEnd(`${endText} without a verdict: ${run.lastErrorLine ?? 'it says no more'}`);
  }

  if (run.end.kind === 'killed' || run.end.exitCode !== report.end.exitStatus)
  {
    return buildNoVerdictEnd(`${endText}, but its output names the code ${report.end.exitStatus}`);
  }

  if (
    report.end.goalLineCount !== report.findings.goalLineCount
    || report.end.errorLineCount !== report.findings.errorLineCount
  )
  {
    return buildNoVerdictEnd('the output of cargo-rattle lacks some of the goals or errors it counts');
  }

  switch (report.end.verdict)
  {
    case 'proved':
      return readProvedEnd(run, report.end);
    case 'timed_out':
      return { kind: 'timed-out', timeoutSeconds: TOOL_STEP_TIMEOUT_SECONDS };
    case 'refused':
      if (report.end.exitStatus === REFUSED_EXIT_STATUS && report.findings.crates.size > 0)
      {
        return { kind: 'refused' };
      }
  }

  const toolText = report.end.message ?? run.lastErrorLine ?? 'it says no more';

  return buildNoVerdictEnd(`${endText} with the verdict ${report.end.verdict}: ${toolText}`);
};

// The names of each crate and of every crate below it.
const buildCrateClosures = (crates: ProofCrate[]): Map<PackageName, Set<string>> =>
{
  const closures = new Map<PackageName, Set<string>>();

  for (const crate of crates)
  {
    const namesBelow = crate.dependencyNames.flatMap((name) => [...closures.get(name) ?? []]);

    closures.set(crate.name, new Set([crate.name, ...namesBelow]));
  }

  return closures;
};

const buildAcceptedAnswers = (crates: ProofCrate[], end: ProveEnd): CrateAnswer[] =>
{
  const closures = buildCrateClosures(crates);
  const crateNames = new Set<string>(crates.map((crate) => crate.name));

  return crates.map((crate) =>
  {
    const closure = closures.get(crate.name);
    const assumed = toReportedNames(end.assumedFunctionNames.filter((functionName) =>
    {
      const declaringName = functionName.split('::')[0] ?? functionName;

      // A function of a crate outside the project counts for each, since nothing says which one calls it.
      return closure?.has(declaringName) === true || !crateNames.has(declaringName);
    }));

    return {
      name: crate.name,
      version: crate.version,
      answer: {
        state: 'accepted',
        cause: {
          kind: 'proved',
          assumed: { functionNames: assumed.names, isComplete: assumed.isComplete && !end.mayLackAssumed },
        },
      },
    };
  });
};

// The answer to a crate whose included file the proof could not read. Check reads every file of the crate, so a crate it
// passes has no fault, and one it names has.
const buildIncludeAnswer = (crateName: PackageName, checkReport: CheckReport | null): CheckAnswer =>
{
  if (checkReport === null)
  {
    throw new Error(`No check read the files that ${crateName} includes.`);
  }

  const errors = readCheckErrors(checkReport);

  if (!errors.success)
  {
    return buildNoVerdictAnswer(errors.error);
  }

  if (errors.value === null)
  {
    return buildNoVerdictAnswer('cargo-rattle did not say whether the compiler takes the files the code includes');
  }

  const error = errors.value.find((sourceError) => sourceError.crateName === crateName);

  return error === undefined
    ? { state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: [INCLUDE_SETTING_NAME] } }
    : buildSourceRejectedAnswer(error);
};

const buildOwnAnswer = (
  crateName: PackageName,
  findings: CrateFindings,
  checkReport: CheckReport | null,
): CheckAnswer =>
{
  const [firstGoal, ...otherGoals] = findings.goals;

  if (findings.rejection !== null)
  {
    return buildSourceRejectedAnswer(findings.rejection);
  }

  if (firstGoal !== undefined)
  {
    return {
      state: 'refused',
      cause: { kind: 'goals-unproved', goals: [firstGoal, ...otherGoals], goalCount: findings.goalCount },
    };
  }

  if (findings.lacksIncludedFile)
  {
    return buildIncludeAnswer(crateName, checkReport);
  }

  if (findings.foreignFunctionNames.length > 0)
  {
    return {
      state: 'uncheckable',
      cause: { kind: 'foreign-call', functionNames: toReportedNames(findings.foreignFunctionNames).names },
    };
  }

  return buildNoVerdictAnswer(findings.compilerFault ?? 'cargo-rattle names no cause');
};

// The answer to each crate of the project; fails with a fault of the toolchain, which says nothing about the project.
export const readCrateAnswers = (run: ProveRun, compilerIntegrity: Integrity): Result<CrateAnswer[], string> =>
{
  const crates = run.toolProject.crates;
  const compilerDigest = integrityToHexDigest(compilerIntegrity);

  if (run.record.success && run.record.value.compilerDigest !== compilerDigest)
  {
    return {
      success: false,
      error:
        `the proof ran with the compiler of the SHA-256 ${run.record.value.compilerDigest}, not with that of ${compilerDigest}`,
    };
  }

  const end = readProofEnd(run);

  switch (end.kind)
  {
    case 'timed-out':
      return {
        success: true,
        value: answerEachCrate(crates, {
          state: 'undecided',
          cause: { kind: 'timed-out', timeoutSeconds: end.timeoutSeconds },
        }),
      };
    case 'no-verdict':
      return { success: true, value: answerEachCrate(crates, buildNoVerdictAnswer(end.message)) };
    case 'proved':
      return { success: true, value: buildAcceptedAnswers(crates, end.end) };
    case 'refused':
    {
      const ownAnswers = new Map([...run.report.findings.crates].map(([name, findings]) =>
      {
        return [name, buildOwnAnswer(name, findings, run.checkReport)] as const;
      }));

      return {
        success: true,
        value: completeCrateAnswers({
          crates: crates,
          ownAnswers: ownAnswers,
          undecidedMessage: 'the proof ended at another package of the project, before it covered this one',
        }),
      };
    }
  }
};
