import type { CheckAnswer, UnprovedGoal } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Integrity } from '@rattlebell/contract/versions';

import type {
  CrateAnswer,
  DetailedAnswer,
  OpenGoal,
  ProofCrate,
  ProofFindings,
  ProvedProgram,
  SourceError,
  TruncatedErrors,
} from '../proof-system.ts';
import type { CheckRun } from './check-report.ts';
import type { ProofRecord } from './proof-record.ts';
import type { CrateFindingGoal, CrateFindings, ProveEnd, ProveReportRun } from './prove-report.ts';
import type { ToolProject, UnsupportedSettingName } from './tool-project.ts';

import { sha256HexToIntegrity } from '@rattlebell/archive/integrity';
import { formatChildProcessOutcome } from '@rattlebell/child-process/child-process';
import { CHECK_GOAL_MAX_COUNT } from '@rattlebell/contract/limits';
import {
  buildNoVerdictAnswer,
  buildTimedOutAnswer,
  cutMessage,
  notReachedAnswer,
  toReportedName,
  toReportedNames,
} from '@rattlebell/contract/reported-text';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import { readCheckErrors } from './check-report.ts';
import { isProofRejection, readReportEnd } from './diagnostic-lines.ts';
import { acceptedFindings, buildRefusedFindings, unknownFindings } from './proof-findings.ts';
import { listFindingsOfKind } from './prove-report.ts';
import { findAnsweringCrateName, listLinkedPrograms, listUnsupportedSettings } from './tool-project.ts';

const buildUnsupportedAnswer = (settings: UnsupportedSettingName[]): CheckAnswer =>
{
  return { state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: settings } };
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
  answer: DetailedAnswer;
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
// checked, and a crate no cause reaches was not reached, since the run ended at another one.
const completeCrateAnswers = (
  crates: ProofCrate[],
  ownAnswers: Map<PackageName, DetailedAnswer>,
): CrateAnswer<DetailedAnswer>[] =>
{
  const answeredByName = new Map<PackageName, AnsweredCrate>();

  for (const crate of crates)
  {
    const inheritedAnswers = crate.dependencyNames
      .map((name) => answeredByName.get(name))
      .filter((below) => below !== undefined)
      .map(findInheritedAnswer)
      .filter((answer) => answer !== null);
    const answer = ownAnswers.get(crate.name)
      ?? inheritedAnswers.find((inherited) => inherited.state === 'refused')
      ?? inheritedAnswers[0]
      ?? notReachedAnswer;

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

  return completeCrateAnswers(crates, ownAnswers);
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

  return completeCrateAnswers(crates, ownAnswers);
};

type ProofJudgementUndecided = {
  kind: 'undecided';
  // Of each crate.
  answer: CheckAnswer;
};

type ProofJudgementProved = {
  kind: 'proved';
  end: ProveEnd;
  record: ProofRecord;
};

type ProofJudgementRefused = {
  kind: 'refused';
  end: ProveEnd;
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

// The names of every crate below each crate, and its own as the last one.
const buildCrateClosures = (crates: ProofCrate[]): Map<PackageName, Set<string>> =>
{
  const closures = new Map<PackageName, Set<string>>();

  for (const crate of crates)
  {
    const namesBelow = crate.dependencyNames.flatMap((name) => [...closures.get(name) ?? []]);

    closures.set(crate.name, new Set([...namesBelow, crate.name]));
  }

  return closures;
};

// The crates the verdict of each program covers, by the name of its crate.
const buildProgramClosures = (toolProject: ToolProject): Map<PackageName, Set<string>> =>
{
  const closures = buildCrateClosures([...toolProject.crates, ...toolProject.programs.map((program) => program.crate)]);

  return new Map(
    listLinkedPrograms(toolProject).map(({ crateName }) =>
    {
      // The generated program is no crate of the project, and stands above the root.
      const names = closures.get(crateName)
        ?? new Set([...closures.get(toolProject.rootCrate.name) ?? [], crateName]);

      return [crateName, names] as const;
    }),
  );
};

// The programs of the record must be those of the project, each with the crates below it, so a program or a crate the
// tool skipped never reads as proved.
const findRecordFault = (toolProject: ToolProject, record: ProofRecord): string | null =>
{
  const closures = buildProgramClosures(toolProject);
  const recordedNames = Object.keys(record.programs);

  if (new Set<string>(closures.keys()).symmetricDifference(new Set(recordedNames)).size > 0)
  {
    return `the record of the proof names ${recordedNames.join(', ') || 'no program'}, not ${
      [...closures.keys()].join(', ')
    }`;
  }

  for (const [programName, expectedNames] of closures)
  {
    const provedNames = new Set(record.programs[programName]?.crates);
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
  }

  return null;
};

const judgeProvedEnd = (proof: FinishedProof, end: ProveEnd): ProofJudgementUndecided | ProofJudgementProved =>
{
  if (end.exit_status !== 0 || proof.report.findings.crates.size > 0 || (end.errors_found ?? 0) > 0)
  {
    return buildNoVerdictJudgement('cargo-rattle says proved, but not without a goal or an error');
  }

  if (end.alone.length > 0)
  {
    return buildNoVerdictJudgement(`cargo-rattle proved ${end.alone.join(', ')} alone, as a part of no program`);
  }

  const recordFault = proof.record.success
    ? findRecordFault(proof.toolProject, proof.record.value)
    : proof.record.error;

  if (!proof.record.success || recordFault !== null)
  {
    return buildNoVerdictJudgement(`cargo-rattle says proved, but ${recordFault}`);
  }

  return { kind: 'proved', end: end, record: proof.record.value };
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

  const foundGoalCount = findings.crates.values().reduce((sum, crateFindings) => sum + crateFindings.goalCount, 0);

  if (end.goals !== foundGoalCount || end.errors !== findings.errorLineCount)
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
        return { kind: 'refused', end: end };
      }
  }

  return buildNoVerdictJudgement(`${endText} with the verdict ${end.verdict}: ${end.message ?? proof.lastErrorLine}`);
};

const buildAcceptedAnswers = (toolProject: ToolProject, end: ProveEnd): CrateAnswer[] =>
{
  const crates = toolProject.crates;
  const closures = buildCrateClosures(crates);

  return crates.map((crate) =>
  {
    const closure = closures.get(crate.name);
    const assumed = toReportedNames(end.assumed.filter((functionName) =>
    {
      const declaringName = findAnsweringCrateName(toolProject, functionName.split('::')[0] ?? functionName);

      // A function of a crate outside the project counts for each, since nothing says which one calls it.
      return declaringName === null || closure?.has(declaringName) === true;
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

const toOpenGoal = (finding: CrateFindingGoal): OpenGoal =>
{
  return {
    ...finding.details,
    place: finding.place,
    functionName: toReportedName(finding.declaration),
    message: finding.message,
  };
};

// What refuses the crate comes first, since it holds whatever else the proof does not take. The included file comes next,
// since the check that reads it can still refuse the crate. What leaves the crate undecided comes last, since every other
// cause is an answer already.
const buildOwnAnswer = (params: {
  crateName: PackageName;
  findings: CrateFindings;
  check: CheckRun | null;
}): DetailedAnswer =>
{
  const [rejection] = listFindingsOfKind(params.findings, 'rejection');

  if (rejection !== undefined)
  {
    return buildSourceRejectedAnswer(rejection);
  }

  const [firstGoal, ...otherGoals] = listFindingsOfKind(params.findings, 'goal')
    .slice(0, CHECK_GOAL_MAX_COUNT)
    .map(toOpenGoal);

  if (firstGoal !== undefined)
  {
    return {
      state: 'refused',
      cause: { kind: 'goals-unproved', goals: [firstGoal, ...otherGoals], goalCount: params.findings.goalCount },
    };
  }

  if (listFindingsOfKind(params.findings, 'unread-include').length > 0)
  {
    return buildIncludeAnswer(params.crateName, params.check);
  }

  const unsupportedSettings = listFindingsOfKind(params.findings, 'unsupported-setting');

  if (unsupportedSettings.length > 0)
  {
    return buildUnsupportedAnswer([...new Set(unsupportedSettings.map((finding) => finding.settingName))]);
  }

  const foreignCalls = listFindingsOfKind(params.findings, 'foreign-call');

  if (foreignCalls.length > 0)
  {
    const functionNames = toReportedNames(foreignCalls.map((finding) => finding.foreignFunctionName)).names;

    return { state: 'uncheckable', cause: { kind: 'foreign-call', functionNames: functionNames } };
  }

  const [undecided] = listFindingsOfKind(params.findings, 'undecided');

  return buildNoVerdictAnswer(undecided?.message ?? 'cargo-rattle names no cause');
};

// The answer as a check gives it, which names each open goal and nothing the tool says beside it.
export const toCheckAnswer = (answer: DetailedAnswer): CheckAnswer =>
{
  if (answer.state !== 'refused' || answer.cause.kind !== 'goals-unproved')
  {
    return answer;
  }

  const goals = answer.cause.goals.map((goal): UnprovedGoal =>
  {
    return { place: goal.place, functionName: goal.functionName, message: goal.message };
  });

  return { state: 'refused', cause: { kind: 'goals-unproved', goals: goals, goalCount: answer.cause.goalCount } };
};

type ProofAnswers = {
  // One per package.
  crates: CrateAnswer<DetailedAnswer>[];
  // The programs of the package whose proof the run made; none where it accepted nothing.
  programs: ProvedToolProgram[];
  findings: ProofFindings;
  truncatedErrors?: TruncatedErrors;
};

export type ProvedToolProgram = Omit<ProvedProgram, 'filePath'> & { crateName: PackageName; };

const listProvedPrograms = (toolProject: ToolProject, record: ProofRecord): ProvedToolProgram[] =>
{
  return listLinkedPrograms(toolProject).flatMap(({ crateName, name }) =>
  {
    const verdict = record.programs[crateName]?.verdict;

    return name === null || verdict === undefined
      ? []
      : [{ name: name, crateName: crateName, integrity: sha256HexToIntegrity(verdict) }];
  });
};

// The answer to each package of the project; fails with a fault of the toolchain, which says nothing about the project.
export const readProofAnswers = (proof: FinishedProof, compilerIntegrity: Integrity): Result<ProofAnswers, string> =>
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
      return {
        success: true,
        value: { crates: answerEachCrate(crates, judgement.answer), programs: [], findings: unknownFindings },
      };
    case 'proved':
      return {
        success: true,
        value: {
          crates: buildAcceptedAnswers(proof.toolProject, judgement.end),
          programs: listProvedPrograms(proof.toolProject, judgement.record),
          findings: acceptedFindings,
        },
      };
    case 'refused':
    {
      const { errors_found: found, errors_listed: listed } = judgement.end;
      const ownAnswers = new Map([...proof.report.findings.crates].map(([name, findings]) =>
      {
        return [name, buildOwnAnswer({ crateName: name, findings: findings, check: proof.check })] as const;
      }));

      return {
        success: true,
        value: {
          crates: completeCrateAnswers(crates, ownAnswers),
          programs: [],
          findings: buildRefusedFindings(proof.report.findings, judgement.end),
          ...(found === null || found === 0 ? {} : { truncatedErrors: { found: found, listed: listed } }),
        },
      };
    }
  }
};
