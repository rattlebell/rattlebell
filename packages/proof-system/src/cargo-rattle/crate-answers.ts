import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Integrity } from '@rattlebell/contract/versions';

import type { CrateAnswer, ProofCrate, SourceError } from '../proof-system.ts';
import type { CheckRun } from './check-report.ts';
import type { ProofRecord } from './proof-record.ts';
import type { CrateFindings, ProveEnd, ProveReportRun } from './prove-report.ts';
import type { ToolProject, UnsupportedSettingName } from './tool-project.ts';

import { formatChildProcessOutcome } from '@rattlebell/child-process/child-process';
import { buildNoVerdictAnswer, cutMessage, toReportedNames } from '@rattlebell/contract/reported-text';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import { readCheckErrors } from './check-report.ts';
import { isProofRejection, readReportEnd } from './diagnostic-lines.ts';
import { getProvedProgramName, listUnsupportedSettings } from './tool-project.ts';

const buildUnsupportedAnswer = (settings: UnsupportedSettingName[]): CheckAnswer =>
{
  return { state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: settings } };
};

const buildTimedOutAnswer = (timeoutSeconds: number): CheckAnswer =>
{
  return { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: timeoutSeconds } };
};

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
// checked, and a crate no cause reaches stays undecided with the message of the caller, which says why nothing is known
// of it.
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
      ownAnswers.set(crate.name, buildUnsupportedAnswer(settings));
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

type ProofJudgementUndecided = {
  kind: 'undecided';
  // Of each crate.
  answer: CheckAnswer;
};

type ProofJudgementProved = {
  kind: 'proved';
  end: ProveEnd;
};

type ProofJudgementRefused = {
  kind: 'refused';
};

type ProofJudgement = ProofJudgementUndecided | ProofJudgementProved | ProofJudgementRefused;

export type FinishedProof = ProveReportRun & {
  toolProject: ToolProject;
  // The check that ran after a proof that could not read an included file; null where the proof read each.
  check: CheckRun | null;
  // Fails with the cause for which the record cannot be read.
  record: Result<ProofRecord, string>;
  // The last line the tool wrote to stderr, or a text that says there is none.
  lastErrorLine: string;
};

// The bound the tool sets itself on each step.
const TOOL_STEP_TIMEOUT_SECONDS = 60 * 60;
// How the tool exits on a refusal. Under the verdict refused it also exits otherwise, such as at a limit of the compiler
// or on a crash of it, which says nothing about the project.
const REFUSED_EXIT_STATUS = 101;

const buildNoVerdictJudgement = (message: string): ProofJudgementUndecided =>
{
  return { kind: 'undecided', answer: buildNoVerdictAnswer(message) };
};

// The crates of the record must be those of the project, so a crate the tool skipped never reads as proved.
const findRecordFault = (toolProject: ToolProject, record: Result<ProofRecord, string>): string | null =>
{
  if (!record.success)
  {
    return record.error;
  }

  const programName = getProvedProgramName(toolProject);
  const program = record.value.programs[programName];

  if (program === undefined || Object.keys(record.value.programs).length > 1)
  {
    return `the record of the proof is not of the one program ${programName}`;
  }

  const expectedNames = new Set<string>([...toolProject.crates.map((crate) => crate.name), programName]);
  const provedNames = new Set(program.crates);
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

const judgeProvedEnd = (proof: FinishedProof, end: ProveEnd): ProofJudgementUndecided | ProofJudgementProved =>
{
  if (end.exit_status !== 0 || proof.report.findings.crates.size > 0)
  {
    return buildNoVerdictJudgement('cargo-rattle says proved, but not without a goal or an error');
  }

  if (end.alone.length > 0)
  {
    const aloneNames = end.alone.join(', ');
    const programName = getProvedProgramName(proof.toolProject);

    return buildNoVerdictJudgement(
      `cargo-rattle proved ${aloneNames} alone, not as a part of the program ${programName}`,
    );
  }

  const recordFault = findRecordFault(proof.toolProject, proof.record);

  return recordFault === null
    ? { kind: 'proved', end: end }
    : buildNoVerdictJudgement(`cargo-rattle says proved, but ${recordFault}`);
};

const judgeProof = (proof: FinishedProof): ProofJudgement =>
{
  if (proof.end.kind === 'timed-out')
  {
    return { kind: 'undecided', answer: buildTimedOutAnswer(proof.end.timeoutSeconds) };
  }

  const findings = proof.report.findings;
  const endLine = readReportEnd(proof.end, proof.report);

  if (!endLine.success)
  {
    return buildNoVerdictJudgement(endLine.error);
  }

  const endText = `cargo-rattle ${formatChildProcessOutcome(proof.end)}`;
  const end = endLine.value;

  if (end === null)
  {
    return buildNoVerdictJudgement(`${endText} without a verdict: ${proof.lastErrorLine}`);
  }

  if (end.goals !== findings.goalLineCount || end.errors !== findings.errorLineCount)
  {
    return buildNoVerdictJudgement('the output of cargo-rattle lacks some of the goals or errors it counts');
  }

  switch (end.verdict)
  {
    case 'proved':
      return judgeProvedEnd(proof, end);
    case 'timed_out':
      return { kind: 'undecided', answer: buildTimedOutAnswer(TOOL_STEP_TIMEOUT_SECONDS) };
    case 'refused':
      if (end.exit_status === REFUSED_EXIT_STATUS && findings.crates.size > 0)
      {
        return { kind: 'refused' };
      }
  }

  return buildNoVerdictJudgement(`${endText} with the verdict ${end.verdict}: ${end.message ?? proof.lastErrorLine}`);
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
    const assumed = toReportedNames(end.assumed.filter((functionName) =>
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
          assumed: { functionNames: assumed.names, isComplete: assumed.isComplete && !end.assumed_may_lack },
        },
      },
    };
  });
};

// The answer to a crate whose included file the proof could not read. Check reads every file of the crate, so a crate it
// names no error of has no fault, and one it refuses for its sources has, also where it lacks the included file. A fault
// of the machine, which check names no crate for, leaves open whether it read this one.
const buildIncludeAnswer = (crateName: PackageName, check: CheckRun | null): CheckAnswer =>
{
  if (check === null)
  {
    throw new Error(`No check read the files that ${crateName} includes.`);
  }

  if (check.end.kind === 'timed-out')
  {
    return buildTimedOutAnswer(check.end.timeoutSeconds);
  }

  const errors = readCheckErrors(check.end, check.report);

  if (!errors.success)
  {
    return buildNoVerdictAnswer(errors.error);
  }

  if (errors.value === null)
  {
    return buildNoVerdictAnswer('cargo-rattle did not say whether the compiler takes the files the code includes');
  }

  const crateErrors = errors.value.filter((sourceError) => sourceError.error.crateName === crateName);
  const rejection = crateErrors.find(isProofRejection);

  if (rejection !== undefined)
  {
    return buildSourceRejectedAnswer(rejection.error);
  }

  const undecidedError = crateErrors[0] ?? errors.value.find((sourceError) => sourceError.ground === 'machine');

  return undecidedError === undefined
    ? buildUnsupportedAnswer(['include'])
    : buildNoVerdictAnswer(undecidedError.error.message);
};

// What refuses the crate comes first, since it holds whatever else the proof does not take. The included file comes next,
// since the check that reads it can still refuse the crate. What leaves the crate undecided comes last, since every other
// cause is an answer already.
const buildOwnAnswer = (params: {
  crateName: PackageName;
  findings: CrateFindings;
  check: CheckRun | null;
}): CheckAnswer =>
{
  const [firstGoal, ...otherGoals] = params.findings.goals;

  if (params.findings.rejection !== null)
  {
    return buildSourceRejectedAnswer(params.findings.rejection);
  }

  if (firstGoal !== undefined)
  {
    return {
      state: 'refused',
      cause: { kind: 'goals-unproved', goals: [firstGoal, ...otherGoals], goalCount: params.findings.goalCount },
    };
  }

  if (params.findings.lacksIncludedFile)
  {
    return buildIncludeAnswer(params.crateName, params.check);
  }

  if (params.findings.unsupportedSettings.length > 0)
  {
    return buildUnsupportedAnswer(params.findings.unsupportedSettings);
  }

  if (params.findings.foreignFunctionNames.length > 0)
  {
    return {
      state: 'uncheckable',
      cause: { kind: 'foreign-call', functionNames: toReportedNames(params.findings.foreignFunctionNames).names },
    };
  }

  return buildNoVerdictAnswer(params.findings.undecidedCause ?? 'cargo-rattle names no cause');
};

// The answer to each crate of the project; fails with a fault of the toolchain, which says nothing about the project.
export const readCrateAnswers = (proof: FinishedProof, compilerIntegrity: Integrity): Result<CrateAnswer[], string> =>
{
  const crates = proof.toolProject.crates;
  const compilerDigest = integrityToHexDigest(compilerIntegrity);

  if (proof.record.success && proof.record.value.compiler_sha256 !== compilerDigest)
  {
    return {
      success: false,
      error:
        `the proof ran with the compiler of the SHA-256 ${proof.record.value.compiler_sha256}, not with that of ${compilerDigest}`,
    };
  }

  const judgement = judgeProof(proof);

  switch (judgement.kind)
  {
    case 'undecided':
      return { success: true, value: answerEachCrate(crates, judgement.answer) };
    case 'proved':
      return { success: true, value: buildAcceptedAnswers(crates, judgement.end) };
    case 'refused':
    {
      const ownAnswers = new Map([...proof.report.findings.crates].map(([name, findings]) =>
      {
        return [name, buildOwnAnswer({ crateName: name, findings: findings, check: proof.check })] as const;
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
