import type { ChildProcessEnd } from '@rattlebell/child-process/child-process';
import type { CheckCommandPackage } from '@rattlebell/contract/command-json';
import type { PackageName } from '@rattlebell/contract/names';
import type { PlatformCheckRefusal, PlatformCheckStep } from '@rattlebell/contract/platform-checks';
import type { BuildEventStderr, BuildEventSummary } from './build-events.ts';
import type { CheckCrate } from './check-plan.ts';

import { archivePathSchema } from '@rattlebell/contract/archive-paths';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { PLATFORM_CHECK_GOAL_MAX_LENGTH } from '@rattlebell/contract/limits';
import { platformCheckStepSchema } from '@rattlebell/contract/platform-checks';

import { isCrateSourcePath } from './check-plan.ts';

// The most characters of a diagnostic a result carries; the shell reads at most this many of each stderr file.
export const DIAGNOSTIC_MAX_LENGTH = 16_000;

// An end of the run of Bazel other than its timeout.
type BazelRunEnd = Exclude<ChildProcessEnd, { kind: 'timed-out'; }>;

type CrateNotBuiltCauseDependency = {
  kind: 'dependency';
  // The direct dependencies of the crate that were not built, in the order of its dependencies.
  names: PackageName[];
};

type CrateNotBuiltCauseTimedOut = {
  kind: 'timed-out';
};

type CrateNotBuiltCauseBazelEnded = {
  kind: 'bazel-ended';
  end: BazelRunEnd;
};

type CrateNotBuiltCause = CrateNotBuiltCauseDependency | CrateNotBuiltCauseTimedOut | CrateNotBuiltCauseBazelEnded;

type CrateRunOutcomeBuilt = {
  name: PackageName;
  kind: 'built';
};

type CrateRunOutcomeStepFailed = {
  name: PackageName;
  kind: 'step-failed';
  mnemonic: string;
  spawnCode: string | null;
  exitCode: number;
  // The stderr text of the action; null when it printed none or the shell could not read it.
  diagnostic: string | null;
};

type CrateRunOutcomeNotBuilt = {
  name: PackageName;
  kind: 'not-built';
  cause: CrateNotBuiltCause;
};

// What the run of Bazel did with one crate.
export type CrateRunOutcome = CrateRunOutcomeBuilt | CrateRunOutcomeStepFailed | CrateRunOutcomeNotBuilt;

type PackageCheckUndecidedCauseRefusalUnread = {
  kind: 'refusal-unread';
  step: PlatformCheckStep;
  diagnostic: string | null;
};

type PackageCheckUndecidedCauseStepFailed = {
  kind: 'step-failed';
  mnemonic: string;
  diagnostic: string | null;
};

type PackageCheckUndecidedCauseDependencyUndecided = {
  kind: 'dependency-undecided';
  names: PackageName[];
};

// The detail of a run beside the state undecided, which the contract leaves to its timeout.
export type PackageCheckUndecidedCause =
  | PackageCheckUndecidedCauseRefusalUnread
  | PackageCheckUndecidedCauseStepFailed
  | PackageCheckUndecidedCauseDependencyUndecided
  | CrateNotBuiltCauseTimedOut
  | CrateNotBuiltCauseBazelEnded;

type PackageCheckResultAccepted = Extract<CheckCommandPackage, { state: 'accepted'; }>;

type PackageCheckResultRefused = Extract<CheckCommandPackage, { state: 'refused'; }>;

// The contract leaves the cause unknown to its reader; bell check writes it as this union.
type PackageCheckResultUndecided =
  & Omit<Extract<CheckCommandPackage, { state: 'undecided'; }>, 'cause'>
  & { cause: PackageCheckUndecidedCause; };

export type PackageCheckResult = PackageCheckResultAccepted | PackageCheckResultRefused | PackageCheckResultUndecided;

type RefusedGoal = Pick<Extract<PlatformCheckRefusal, { kind: 'goal-failed'; }>, 'goal' | 'place'>;

const truncateDiagnostic = (text: string): string =>
{
  const characters = Array.from(text);

  if (characters.length <= DIAGNOSTIC_MAX_LENGTH)
  {
    return text;
  }

  return characters.slice(0, DIAGNOSTIC_MAX_LENGTH).join('');
};

const findActionDiagnostic = (params: {
  stderr: BuildEventStderr | null;
  diagnostics: Record<string, string>;
}): string | null =>
{
  if (params.stderr === null)
  {
    return null;
  }

  switch (params.stderr.kind)
  {
    case 'file':
    {
      const text = params.diagnostics[params.stderr.uri];

      return text === undefined ? null : truncateDiagnostic(text);
    }
    case 'contents':
    {
      return truncateDiagnostic(params.stderr.text);
    }
  }
};

// The outcome of a library once its own target built: its verdict binary decides it. A failed action of the verdict
// package is the library's step failure, read as a refusal where it names a goal; the verdict built is the library
// built; the verdict neither built nor failed is a run that ended before it, read as not built.
const toVerdictFoldedOutcome = (params: {
  crate: CheckCrate;
  verdictBazelPackage: string;
  verdictLabel: string;
  events: BuildEventSummary;
  runEnd: ChildProcessEnd;
  diagnostics: Record<string, string>;
}): CrateRunOutcome =>
{
  const verdictFailedAction = params.events.failedActions.find((action) =>
  {
    return action.packageName === params.verdictBazelPackage;
  });

  if (verdictFailedAction !== undefined)
  {
    return {
      name: params.crate.name,
      kind: 'step-failed',
      mnemonic: verdictFailedAction.mnemonic,
      spawnCode: verdictFailedAction.spawnCode,
      exitCode: verdictFailedAction.exitCode,
      diagnostic: findActionDiagnostic({ stderr: verdictFailedAction.stderr, diagnostics: params.diagnostics }),
    };
  }

  if (params.events.builtLabels.includes(params.verdictLabel))
  {
    return { name: params.crate.name, kind: 'built' };
  }

  if (params.runEnd.kind === 'timed-out')
  {
    return { name: params.crate.name, kind: 'not-built', cause: { kind: 'timed-out' } };
  }

  return { name: params.crate.name, kind: 'not-built', cause: { kind: 'bazel-ended', end: params.runEnd } };
};

const toCrateRunOutcome = (params: {
  crate: CheckCrate;
  events: BuildEventSummary;
  runEnd: ChildProcessEnd;
  diagnostics: Record<string, string>;
  outcomesBelow: Map<PackageName, CrateRunOutcome>;
}): CrateRunOutcome =>
{
  // The rules run proving actions under targets of their own, such as NAME.tests, so a failed action of the crate and a
  // crate below it not built each outweigh a built label.
  const failedAction = params.events.failedActions.find((action) =>
  {
    return action.packageName === params.crate.bazelPackage;
  });

  if (failedAction !== undefined)
  {
    return {
      name: params.crate.name,
      kind: 'step-failed',
      mnemonic: failedAction.mnemonic,
      spawnCode: failedAction.spawnCode,
      exitCode: failedAction.exitCode,
      diagnostic: findActionDiagnostic({ stderr: failedAction.stderr, diagnostics: params.diagnostics }),
    };
  }

  const unbuiltDependencyNames = params.crate.dependencyNames.filter((dependencyName) =>
  {
    const outcome = params.outcomesBelow.get(dependencyName);

    if (outcome === undefined)
    {
      throw new Error(`The crate ${params.crate.name} stands before its dependency ${dependencyName} in the check.`);
    }

    return outcome.kind !== 'built';
  });

  if (unbuiltDependencyNames.length > 0)
  {
    return {
      name: params.crate.name,
      kind: 'not-built',
      cause: { kind: 'dependency', names: unbuiltDependencyNames },
    };
  }

  if (params.events.builtLabels.includes(params.crate.label))
  {
    // A library's own target builds past a hole a program that links it would not; its verdict binary is that program.
    if (params.crate.verdictBazelPackage !== null && params.crate.verdictLabel !== null)
    {
      return toVerdictFoldedOutcome({
        crate: params.crate,
        verdictBazelPackage: params.crate.verdictBazelPackage,
        verdictLabel: params.crate.verdictLabel,
        events: params.events,
        runEnd: params.runEnd,
        diagnostics: params.diagnostics,
      });
    }

    return { name: params.crate.name, kind: 'built' };
  }

  if (params.runEnd.kind === 'timed-out')
  {
    return { name: params.crate.name, kind: 'not-built', cause: { kind: 'timed-out' } };
  }

  return { name: params.crate.name, kind: 'not-built', cause: { kind: 'bazel-ended', end: params.runEnd } };
};

// One outcome per crate, in the order of the crates, each after the crates it depends on. The diagnostics hold the text
// of each stderr file of a failed action by its URI, which the shell read; a file it could not read has no entry.
export const toCrateRunOutcomes = (params: {
  crates: CheckCrate[];
  events: BuildEventSummary;
  runEnd: ChildProcessEnd;
  diagnostics: Record<string, string>;
}): CrateRunOutcome[] =>
{
  const outcomes = new Map<PackageName, CrateRunOutcome>();

  for (const crate of params.crates)
  {
    const outcome = toCrateRunOutcome({
      crate: crate,
      events: params.events,
      runEnd: params.runEnd,
      diagnostics: params.diagnostics,
      outcomesBelow: outcomes,
    });

    outcomes.set(crate.name, outcome);
  }

  return [...outcomes.values()];
};

// As Rattle 3237c14 prints a goal that no proof answers, read from the first platform checks: a line
// --> <path>:<line>:<column> places the function, and below it stands one line goal <name>, line <n> : <statement> per
// goal. No run has shown yet how Rattle prints a goal whose proof fails.
const GOAL_LINE_PATTERN = /^\s*goal (\S.*)$/;
const GOAL_PLACE_PATTERN = /^\s*--> (.+):(\d+):(\d+)\s*$/;

type PrintedGoal = {
  text: string;
  // The index of its line in the diagnostic.
  lineIndex: number;
};

const findFirstPrintedGoal = (lines: string[]): PrintedGoal | null =>
{
  for (const [lineIndex, line] of lines.entries())
  {
    const text = GOAL_LINE_PATTERN.exec(line)?.[1];

    if (text !== undefined)
    {
      return { text: text.trimEnd(), lineIndex: lineIndex };
    }
  }

  return null;
};

// The contract bounds a goal by UTF-16 code units; a statement past the bound is cut, one unit earlier where the cut
// would split a surrogate pair, so a long goal still refuses.
const cutGoalToContract = (goal: string): string =>
{
  if (goal.length <= PLATFORM_CHECK_GOAL_MAX_LENGTH)
  {
    return goal;
  }

  const cut = goal.slice(0, PLATFORM_CHECK_GOAL_MAX_LENGTH);

  return cut.isWellFormed() ? cut : cut.slice(0, -1);
};

// The path Rattle prints leads to the workspace folder of the crate, its Bazel package; the first folder of that name
// after which a source path of the package follows ends that lead.
const findPackageRelativePath = (printedPath: string, bazelPackage: string): string | null =>
{
  const segments = printedPath.split('/');

  for (const [index, segment] of segments.entries())
  {
    if (segment !== bazelPackage)
    {
      continue;
    }

    const relativePath = segments.slice(index + 1).join('/');

    if (isCrateSourcePath(relativePath) && archivePathSchema.safeParse(relativePath).success)
    {
      return relativePath;
    }
  }

  return null;
};

// The first goal of the stderr text of a failed proving step of the crate, with the place printed above it; null for any
// text of another form.
export const findRefusedGoal = (diagnostic: string, bazelPackage: string): RefusedGoal | null =>
{
  const lines = diagnostic.split('\n');
  const goal = findFirstPrintedGoal(lines);

  if (goal === null)
  {
    return null;
  }

  const placeMatches = lines.slice(0, goal.lineIndex).map((line) => GOAL_PLACE_PATTERN.exec(line));
  const placeMatch = placeMatches.findLast((match) => match !== null) ?? null;

  if (placeMatch === null || placeMatch[1] === undefined)
  {
    return null;
  }

  const path = findPackageRelativePath(placeMatch[1], bazelPackage);
  const line = Number(placeMatch[2]);
  const column = Number(placeMatch[3]);

  if (path === null || line < 1 || column < 1)
  {
    return null;
  }

  return { goal: cutGoalToContract(goal.text), place: { path: path, line: line, column: column } };
};

// The rules of Rattle name the action of each step "Rattle" + step.title().
const buildStepMnemonic = (step: PlatformCheckStep): string =>
{
  return `Rattle${step.charAt(0).toUpperCase()}${step.slice(1)}`;
};

const findProvingStep = (mnemonic: string): PlatformCheckStep | null =>
{
  const step = platformCheckStepSchema.options.find((candidate) => buildStepMnemonic(candidate) === mnemonic);

  return step ?? null;
};

// Assumed, since no run here saw Rattle refuse a proof: Rattle ends a failed proof by exiting itself with a code from 1
// to 127. A code from 128 is a death by a signal, and another spawn code a crash or a kill of the prover.
const isProofRefusalExit = (outcome: CrateRunOutcomeStepFailed): boolean =>
{
  return outcome.spawnCode === 'NON_ZERO_EXIT' && outcome.exitCode >= 1 && outcome.exitCode <= 127;
};

const toStepFailedCheckResult = (params: {
  crate: CheckCrate;
  outcome: CrateRunOutcomeStepFailed;
}): PackageCheckResult =>
{
  const step = findProvingStep(params.outcome.mnemonic);

  if (step === null || !isProofRefusalExit(params.outcome))
  {
    return {
      name: params.crate.name,
      version: params.crate.version,
      state: 'undecided',
      cause: { kind: 'step-failed', mnemonic: params.outcome.mnemonic, diagnostic: params.outcome.diagnostic },
    };
  }

  const refusedGoal = params.outcome.diagnostic === null
    ? null
    : findRefusedGoal(params.outcome.diagnostic, params.crate.bazelPackage);

  if (refusedGoal === null)
  {
    return {
      name: params.crate.name,
      version: params.crate.version,
      state: 'undecided',
      cause: { kind: 'refusal-unread', step: step, diagnostic: params.outcome.diagnostic },
    };
  }

  return {
    name: params.crate.name,
    version: params.crate.version,
    state: 'refused',
    refusal: { kind: 'goal-failed', step: step, goal: refusedGoal.goal, place: refusedGoal.place },
  };
};

const getResultBelow = (params: {
  dependencyName: PackageName;
  resultsBelow: Map<PackageName, PackageCheckResult>;
}): PackageCheckResult =>
{
  const result = params.resultsBelow.get(params.dependencyName);

  if (result === undefined)
  {
    throw new Error(`The dependency ${params.dependencyName} has no result before the crates that depend on it.`);
  }

  return result;
};

const toNotBuiltCheckResult = (params: {
  crate: CheckCrate;
  cause: CrateNotBuiltCause;
  resultsBelow: Map<PackageName, PackageCheckResult>;
}): PackageCheckResult =>
{
  switch (params.cause.kind)
  {
    case 'dependency':
    {
      const dependencyResults = params.cause.names.map((dependencyName) =>
      {
        return getResultBelow({ dependencyName: dependencyName, resultsBelow: params.resultsBelow });
      });
      const refusedDependency = dependencyResults
        .filter((result) => result.state === 'refused')
        .toSorted((left, right) => compareCodeUnits(left.name, right.name))
        .at(0);

      if (refusedDependency === undefined)
      {
        return {
          name: params.crate.name,
          version: params.crate.version,
          state: 'undecided',
          cause: { kind: 'dependency-undecided', names: params.cause.names },
        };
      }

      return {
        name: params.crate.name,
        version: params.crate.version,
        state: 'refused',
        refusal: { kind: 'dependency-refused', name: refusedDependency.name, version: refusedDependency.version },
      };
    }
    case 'timed-out':
    case 'bazel-ended':
    {
      return { name: params.crate.name, version: params.crate.version, state: 'undecided', cause: params.cause };
    }
  }
};

const toPackageCheckResult = (params: {
  crate: CheckCrate;
  outcome: CrateRunOutcome;
  resultsBelow: Map<PackageName, PackageCheckResult>;
}): PackageCheckResult =>
{
  switch (params.outcome.kind)
  {
    case 'built':
    {
      return { name: params.crate.name, version: params.crate.version, state: 'accepted' };
    }
    case 'step-failed':
    {
      return toStepFailedCheckResult({ crate: params.crate, outcome: params.outcome });
    }
    case 'not-built':
    {
      return toNotBuiltCheckResult({
        crate: params.crate,
        cause: params.outcome.cause,
        resultsBelow: params.resultsBelow,
      });
    }
  }
};

// One result per crate in the order of the crates, so each sees the results of the crates below it.
export const toPackageCheckResults = (params: {
  crates: CheckCrate[];
  outcomes: CrateRunOutcome[];
}): PackageCheckResult[] =>
{
  const results = new Map<PackageName, PackageCheckResult>();

  for (const crate of params.crates)
  {
    const outcome = params.outcomes.find((candidate) => candidate.name === crate.name);

    if (outcome === undefined)
    {
      throw new Error(`The run of the check holds no outcome for the crate ${crate.name}.`);
    }

    results.set(crate.name, toPackageCheckResult({ crate: crate, outcome: outcome, resultsBelow: results }));
  }

  return [...results.values()];
};

// 2 when any package is refused, 3 when none is refused and any is undecided, 0 when every package is accepted; 1 stays
// the status of an error before any run.
export const getCheckExitStatus = (results: PackageCheckResult[]): 0 | 2 | 3 =>
{
  if (results.some((result) => result.state === 'refused'))
  {
    return 2;
  }

  if (results.some((result) => result.state === 'undecided'))
  {
    return 3;
  }

  return 0;
};
