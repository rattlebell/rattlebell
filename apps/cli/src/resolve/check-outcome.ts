import type { ChildProcessEnd } from '@rattlebell/child-process/child-process';
import type { CheckCommandPackage, CheckCommandRefusal } from '@rattlebell/contract/command-json';
import type { PackageName } from '@rattlebell/contract/names';
import type { FailedGoal, OpenAssumption, PlatformCheckStep } from '@rattlebell/contract/platform-checks';
import type { BuildEventStderr, BuildEventSummary } from './build-events.ts';
import type { RattleError } from './rattle-errors.ts';
import type { WorkspaceCrate, WorkspaceTarget } from './workspace-plan.ts';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { findRootRefusal, isPlatformCheckRefusal } from '@rattlebell/contract/command-json';
import {
  CHECK_GOAL_MAX_COUNT,
  CHECK_SOURCE_MESSAGE_MAX_LENGTH,
  PLATFORM_CHECK_ASSUMPTION_MAX_COUNT,
  PLATFORM_CHECK_ASSUMPTION_NAME_MAX_LENGTH,
  PLATFORM_CHECK_GOAL_MAX_LENGTH,
} from '@rattlebell/contract/limits';
import { assumptionNameRefusedCharacters, platformCheckStepSchema } from '@rattlebell/contract/platform-checks';

import { isSignalDeathExitCode } from './bazel/end.ts';
import { getCrateDeclarations } from './bodies-file.ts';
import { findVerdictAssumptions } from './open-assumptions.ts';
import { parseRattleErrors } from './rattle-errors.ts';

// The most characters of a diagnostic a result carries.
export const DIAGNOSTIC_MAX_LENGTH = 16_000;

// The most bytes the shell reads of the stderr file of a failed step, by which the step is judged.
export const FAILED_STEP_TEXT_MAX_BYTES = 1024 * 1024;

// An end of the run of Bazel other than its timeout.
type BazelRunEnd = Exclude<ChildProcessEnd, { kind: 'timed-out'; }>;

type TargetNotBuiltCauseDependency = {
  kind: 'dependency';
  // The direct dependencies of the crate whose own target was not built, in the order of its dependencies.
  names: PackageName[];
};

type TargetNotBuiltCauseTimedOut = {
  kind: 'timed-out';
};

type TargetNotBuiltCauseBazelEnded = {
  kind: 'bazel-ended';
  end: BazelRunEnd;
};

type TargetNotBuiltCause = TargetNotBuiltCauseDependency | TargetNotBuiltCauseTimedOut | TargetNotBuiltCauseBazelEnded;

type TargetRunOutcomeBuilt = {
  kind: 'built';
};

export type TargetRunOutcomeStepFailed = {
  kind: 'step-failed';
  mnemonic: string;
  spawnCode: string | null;
  exitCode: number;
  // The stderr text of the action as read; null when it printed none or the shell could not read it.
  text: string | null;
};

type TargetRunOutcomeNotBuilt = {
  kind: 'not-built';
  cause: TargetNotBuiltCause;
};

// What the run of Bazel did with one target of a crate.
export type TargetRunOutcome = TargetRunOutcomeBuilt | TargetRunOutcomeStepFailed | TargetRunOutcomeNotBuilt;

// What the run of Bazel did with one crate.
export type CrateRunOutcome = {
  crate: WorkspaceCrate;
  ownOutcome: TargetRunOutcome;
  // Decides the crate once its own target built; the crates above wait for the own target alone.
  verdictOutcome: TargetRunOutcome;
  // What the crate declares and nothing proves, which its verdict passes over where nothing uses it; null where that is
  // unread.
  declarations: OpenAssumption[] | null;
};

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

// The verdict of a library passed, and the check could not read which declarations of it nothing proves.
type PackageCheckUndecidedCauseDeclarationsUnread = {
  kind: 'declarations-unread';
};

// The detail of a run beside the state undecided, which the contract leaves to its timeout.
export type PackageCheckUndecidedCause =
  | PackageCheckUndecidedCauseRefusalUnread
  | PackageCheckUndecidedCauseStepFailed
  | PackageCheckUndecidedCauseDependencyUndecided
  | PackageCheckUndecidedCauseDeclarationsUnread
  | TargetNotBuiltCauseTimedOut
  | TargetNotBuiltCauseBazelEnded;

type PackageCheckResultAccepted = Extract<CheckCommandPackage, { state: 'accepted'; }>;

type PackageCheckResultRefused = Extract<CheckCommandPackage, { state: 'refused'; }>;

// The contract leaves the cause unknown to its reader; bell check writes it as this union.
type PackageCheckResultUndecided =
  & Omit<Extract<CheckCommandPackage, { state: 'undecided'; }>, 'cause'>
  & { cause: PackageCheckUndecidedCause; };

export type PackageCheckResult = PackageCheckResultAccepted | PackageCheckResultRefused | PackageCheckResultUndecided;

// What the check says of a package one of whose steps failed.
export type FailedStepDecision =
  | Omit<PackageCheckResultRefused, 'name' | 'version'>
  | {
    state: 'undecided';
    cause: PackageCheckUndecidedCauseRefusalUnread | PackageCheckUndecidedCauseStepFailed;
  };

// What the check says of a package, without which package that is.
type PackageCheckDecision =
  | Omit<PackageCheckResultAccepted, 'name' | 'version'>
  | Omit<PackageCheckResultRefused, 'name' | 'version'>
  | Omit<PackageCheckResultUndecided, 'name' | 'version'>;

type SourceRejectedRefusal = Extract<CheckCommandRefusal, { kind: 'source-rejected'; }>;

const truncateDiagnostic = (text: string): string =>
{
  const characters = Array.from(text);

  if (characters.length <= DIAGNOSTIC_MAX_LENGTH)
  {
    return text;
  }

  return characters.slice(0, DIAGNOSTIC_MAX_LENGTH).join('');
};

const findActionText = (params: {
  stderr: BuildEventStderr | null;
  failedStepTexts: Record<string, string>;
}): string | null =>
{
  if (params.stderr === null)
  {
    return null;
  }

  switch (params.stderr.kind)
  {
    case 'file':
      return params.failedStepTexts[params.stderr.uri] ?? null;
    case 'contents':
      return params.stderr.text;
  }
};

const toTargetRunOutcome = (params: {
  target: WorkspaceTarget;
  // The crates the target waits for whose own target was not built.
  unbuiltDependencyNames: PackageName[];
  events: BuildEventSummary;
  runEnd: ChildProcessEnd;
  failedStepTexts: Record<string, string>;
}): TargetRunOutcome =>
{
  // The rules run proving actions under targets of their own, such as NAME.tests, so a failed action of the package and
  // a crate below it not built each outweigh a built label.
  const failedAction = params.events.failedActions.find((action) =>
  {
    return action.packageName === params.target.bazelPackage;
  });

  if (failedAction !== undefined)
  {
    return {
      kind: 'step-failed',
      mnemonic: failedAction.mnemonic,
      spawnCode: failedAction.spawnCode,
      exitCode: failedAction.exitCode,
      text: findActionText({ stderr: failedAction.stderr, failedStepTexts: params.failedStepTexts }),
    };
  }

  if (params.unbuiltDependencyNames.length > 0)
  {
    return { kind: 'not-built', cause: { kind: 'dependency', names: params.unbuiltDependencyNames } };
  }

  if (params.events.builtLabels.includes(params.target.label))
  {
    return { kind: 'built' };
  }

  if (params.runEnd.kind === 'timed-out')
  {
    return { kind: 'not-built', cause: { kind: 'timed-out' } };
  }

  return { kind: 'not-built', cause: { kind: 'bazel-ended', end: params.runEnd } };
};

const toCrateRunOutcome = (params: {
  crate: WorkspaceCrate;
  events: BuildEventSummary;
  runEnd: ChildProcessEnd;
  failedStepTexts: Record<string, string>;
  declarations: Record<string, OpenAssumption[] | null>;
  outcomesBelow: Map<PackageName, CrateRunOutcome>;
}): CrateRunOutcome =>
{
  const unbuiltDependencyNames = params.crate.dependencyNames.filter((dependencyName) =>
  {
    const outcome = params.outcomesBelow.get(dependencyName);

    if (outcome === undefined)
    {
      throw new Error(`The crate ${params.crate.name} stands before its dependency ${dependencyName} in the check.`);
    }

    return outcome.ownOutcome.kind !== 'built';
  });

  const toOutcome = (target: WorkspaceTarget): TargetRunOutcome =>
  {
    return toTargetRunOutcome({
      target: target,
      unbuiltDependencyNames: unbuiltDependencyNames,
      events: params.events,
      runEnd: params.runEnd,
      failedStepTexts: params.failedStepTexts,
    });
  };

  return {
    crate: params.crate,
    ownOutcome: toOutcome(params.crate.ownTarget),
    verdictOutcome: toOutcome(params.crate.verdictTarget),
    declarations: getCrateDeclarations({ crate: params.crate, declarations: params.declarations }),
  };
};

// One outcome per crate, in the order of the crates, each after the crates it depends on.
export const toCrateRunOutcomes = (params: {
  crates: WorkspaceCrate[];
  events: BuildEventSummary;
  runEnd: ChildProcessEnd;
  // The text of each stderr file of a failed action by its URI; a file the shell could not read has no entry.
  failedStepTexts: Record<string, string>;
  // What each of the listed bodies files declares, by its name; null, or no entry, where it was not read.
  declarations: Record<string, OpenAssumption[] | null>;
}): CrateRunOutcome[] =>
{
  const outcomes = new Map<PackageName, CrateRunOutcome>();

  for (const crate of params.crates)
  {
    const outcome = toCrateRunOutcome({
      crate: crate,
      events: params.events,
      runEnd: params.runEnd,
      failedStepTexts: params.failedStepTexts,
      declarations: params.declarations,
      outcomesBelow: outcomes,
    });

    outcomes.set(crate.name, outcome);
  }

  return [...outcomes.values()];
};

// The contract bounds a goal, a message, and a name by UTF-16 code units; a text past the bound is cut, one unit earlier
// where the cut would split a surrogate pair, so a long one still refuses.
const cutToContract = (text: string, maxLength: number): string =>
{
  if (text.length <= maxLength)
  {
    return text;
  }

  const cut = text.slice(0, maxLength);

  return cut.isWellFormed() ? cut : cut.slice(0, -1);
};

// Stands for a name of which the contract takes no character, so the item still refuses.
const UNNAMED_ASSUMPTION_NAME = 'an item whose name bell cannot print';

const cutAssumptionNameToContract = (name: string): string =>
{
  const printableName = name.replaceAll(assumptionNameRefusedCharacters, '');

  if (printableName === '')
  {
    return UNNAMED_ASSUMPTION_NAME;
  }

  return cutToContract(printableName, PLATFORM_CHECK_ASSUMPTION_NAME_MAX_LENGTH);
};

// Each name once, in the order given, at most as many as the contract takes, so a long list still refuses.
const cutAssumptionsToContract = (assumptions: OpenAssumption[]): OpenAssumption[] =>
{
  const assumptionsByName = new Map<string, OpenAssumption>();

  for (const assumption of assumptions)
  {
    const name = cutAssumptionNameToContract(assumption.name);

    if (!assumptionsByName.has(name))
    {
      assumptionsByName.set(name, { kind: assumption.kind, name: name });
    }
  }

  return [...assumptionsByName.values()].slice(0, PLATFORM_CHECK_ASSUMPTION_MAX_COUNT);
};

// Every goal with the place of its function, in the order of Rattle, at most as many as the contract takes; a goal
// without a place in the package is none.
const listFailedGoals = (errors: RattleError[]): FailedGoal[] =>
{
  const failedGoals = errors.flatMap((error): FailedGoal[] =>
  {
    const place = error.place;

    if (error.kind !== 'goals' || place === null)
    {
      return [];
    }

    return error.goals.map((goal) =>
    {
      return { goal: cutToContract(goal.text, PLATFORM_CHECK_GOAL_MAX_LENGTH), place: place };
    });
  });

  return failedGoals.slice(0, CHECK_GOAL_MAX_COUNT);
};

// The first hole or mistake Rattle places in the package; null beside a goal, also one without such a place.
const findSourceRejection = (errors: RattleError[]): SourceRejectedRefusal | null =>
{
  if (errors.some((error) => error.kind === 'goals'))
  {
    return null;
  }

  for (const error of errors)
  {
    if (error.kind !== 'compiler-fault' && error.place !== null)
    {
      return {
        kind: 'source-rejected',
        message: cutToContract(error.message, CHECK_SOURCE_MESSAGE_MAX_LENGTH),
        place: error.place,
      };
    }
  }

  return null;
};

const RATTLE_MNEMONIC_PREFIX = 'Rattle';

// The rules of Rattle name the action of each step "Rattle" + step.title().
const buildStepMnemonic = (step: PlatformCheckStep): string =>
{
  return `${RATTLE_MNEMONIC_PREFIX}${step.charAt(0).toUpperCase()}${step.slice(1)}`;
};

const findProvingStep = (mnemonic: string): PlatformCheckStep | null =>
{
  const step = platformCheckStepSchema.options.find((candidate) => buildStepMnemonic(candidate) === mnemonic);

  return step ?? null;
};

// Rattle ends a refusal by exiting itself with a code other than 0, as the runs with a failed verdict showed. Another
// spawn code is a crash or a kill of the prover.
const isRattleRefusal = (outcome: TargetRunOutcomeStepFailed): boolean =>
{
  return outcome.mnemonic.startsWith(RATTLE_MNEMONIC_PREFIX) && outcome.spawnCode === 'NON_ZERO_EXIT'
    && outcome.exitCode >= 1 && !isSignalDeathExitCode(outcome.exitCode);
};

// The proving step that said no; null for a step that proves nothing, and for one that did not end by itself.
const findRefusingStep = (outcome: TargetRunOutcomeStepFailed): PlatformCheckStep | null =>
{
  return isRattleRefusal(outcome) ? findProvingStep(outcome.mnemonic) : null;
};

// The errors of the step by which Rattle refused the target; empty for every other outcome.
const listRefusalErrors = (outcome: TargetRunOutcome, bazelPackage: string): RattleError[] =>
{
  if (outcome.kind !== 'step-failed' || !isRattleRefusal(outcome) || outcome.text === null)
  {
    return [];
  }

  return parseRattleErrors(outcome.text, bazelPackage).errors;
};

// What the failed verdict of a target names as open; empty for every other outcome.
const findOutcomeAssumptions = (params: {
  outcome: TargetRunOutcome;
  errors: RattleError[];
  crateNames: PackageName[];
}): OpenAssumption[] =>
{
  if (params.outcome.kind !== 'step-failed' || findRefusingStep(params.outcome) !== 'verdict')
  {
    return [];
  }

  return findVerdictAssumptions({ errors: params.errors, crateNames: params.crateNames });
};

const decideStepFailed = (params: {
  outcome: TargetRunOutcomeStepFailed;
  errors: RattleError[];
  isOwnTargetBuilt: boolean;
}): FailedStepDecision =>
{
  const step = findRefusingStep(params.outcome);
  const goals = listFailedGoals(params.errors);
  const firstGoal = goals[0];

  if (step !== null && firstGoal !== undefined)
  {
    return {
      state: 'refused',
      refusal: { kind: 'goal-failed', step: step, goal: firstGoal.goal, place: firstGoal.place },
      goals: goals,
    };
  }

  // Rattle took the source of a crate whose own target built, so a mistake in the program of its verdict is none of it.
  const sourceRejection = params.isOwnTargetBuilt ? null : findSourceRejection(params.errors);

  if (sourceRejection !== null)
  {
    return { state: 'refused', refusal: sourceRejection };
  }

  const diagnostic = params.outcome.text === null ? null : truncateDiagnostic(params.outcome.text);

  if (step === null)
  {
    return {
      state: 'undecided',
      cause: { kind: 'step-failed', mnemonic: params.outcome.mnemonic, diagnostic: diagnostic },
    };
  }

  return { state: 'undecided', cause: { kind: 'refusal-unread', step: step, diagnostic: diagnostic } };
};

// What a failed step of the crate itself says of it in a direct run, read as decideCrate reads the failed action of an
// own target that Bazel did not build.
export const decideOwnStepFailed = (params: {
  crate: WorkspaceCrate;
  outcome: TargetRunOutcomeStepFailed;
  // Every crate of the check.
  crateNames: PackageName[];
}): FailedStepDecision =>
{
  const errors = listRefusalErrors(params.outcome, params.crate.ownTarget.bazelPackage);
  const assumptions = cutAssumptionsToContract(
    findOutcomeAssumptions({ outcome: params.outcome, errors: errors, crateNames: params.crateNames }),
  );

  if (assumptions.length > 0)
  {
    return { state: 'refused', refusal: { kind: 'assumption-open', assumptions: assumptions } };
  }

  return decideStepFailed({ outcome: params.outcome, errors: errors, isOwnTargetBuilt: false });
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

const decideNotBuilt = (
  cause: TargetNotBuiltCause,
  resultsBelow: Map<PackageName, PackageCheckResult>,
): PackageCheckDecision =>
{
  switch (cause.kind)
  {
    case 'dependency':
    {
      const dependencyResults = cause.names.map((dependencyName) =>
      {
        return getResultBelow({ dependencyName: dependencyName, resultsBelow: resultsBelow });
      });
      const refusedDependencies = dependencyResults
        .filter((result) => result.state === 'refused')
        .toSorted((left, right) => compareCodeUnits(left.name, right.name));
      const packagesBelow = [...resultsBelow.values()];
      // One entry names one dependency, and the platform stores no refusal that rests on one it does not know, so a
      // dependency whose root refusal it knows goes first.
      const refusedDependency = refusedDependencies.find((result) =>
      {
        const rootRefusal = findRootRefusal(result.refusal, packagesBelow);

        return rootRefusal !== null && isPlatformCheckRefusal(rootRefusal);
      }) ?? refusedDependencies[0];

      if (refusedDependency === undefined)
      {
        return { state: 'undecided', cause: { kind: 'dependency-undecided', names: cause.names } };
      }

      return {
        state: 'refused',
        refusal: { kind: 'dependency-refused', name: refusedDependency.name, version: refusedDependency.version },
      };
    }
    case 'timed-out':
    case 'bazel-ended':
    {
      return { state: 'undecided', cause: cause };
    }
  }
};

// The own target decides a crate until it is built, then its verdict.
const getDecidingOutcome = (outcome: CrateRunOutcome): TargetRunOutcome =>
{
  return outcome.ownOutcome.kind === 'built' ? outcome.verdictOutcome : outcome.ownOutcome;
};

// Whether Bazel ended before it decided a crate, so another build may decide it.
export const hasCrateLeftOpen = (outcomes: CrateRunOutcome[]): boolean =>
{
  return outcomes.some((outcome) =>
  {
    const decidingOutcome = getDecidingOutcome(outcome);

    return decidingOutcome.kind === 'not-built' && decidingOutcome.cause.kind !== 'dependency';
  });
};

const decideCrate = (params: {
  outcome: CrateRunOutcome;
  // Every crate of the check.
  crateNames: PackageName[];
  resultsBelow: Map<PackageName, PackageCheckResult>;
}): PackageCheckDecision =>
{
  const isOwnTargetBuilt = params.outcome.ownOutcome.kind === 'built';
  const decidingOutcome = getDecidingOutcome(params.outcome);
  const errors = listRefusalErrors(decidingOutcome, params.outcome.crate.ownTarget.bazelPackage);
  const declaredAssumptions = isOwnTargetBuilt ? params.outcome.declarations ?? [] : [];
  const assumptions = cutAssumptionsToContract([
    ...findOutcomeAssumptions({ outcome: decidingOutcome, errors: errors, crateNames: params.crateNames }),
    ...declaredAssumptions,
  ]);

  if (assumptions.length > 0)
  {
    return { state: 'refused', refusal: { kind: 'assumption-open', assumptions: assumptions } };
  }

  switch (decidingOutcome.kind)
  {
    case 'built':
    {
      if (params.outcome.declarations === null)
      {
        return { state: 'undecided', cause: { kind: 'declarations-unread' } };
      }

      return { state: 'accepted' };
    }
    case 'step-failed':
    {
      return decideStepFailed({
        outcome: decidingOutcome,
        errors: errors,
        isOwnTargetBuilt: isOwnTargetBuilt,
      });
    }
    case 'not-built':
    {
      return decideNotBuilt(decidingOutcome.cause, params.resultsBelow);
    }
  }
};

// One result per outcome in their order, in which each crate stands after those it depends on.
export const toPackageCheckResults = (outcomes: CrateRunOutcome[]): PackageCheckResult[] =>
{
  const crateNames = outcomes.map((outcome) => outcome.crate.name);
  const results = new Map<PackageName, PackageCheckResult>();

  for (const outcome of outcomes)
  {
    const decision = decideCrate({ outcome: outcome, crateNames: crateNames, resultsBelow: results });

    results.set(outcome.crate.name, { name: outcome.crate.name, version: outcome.crate.version, ...decision });
  }

  return [...results.values()];
};

// How many crates of a build are accepted or refused.
export const countDecidedCrates = (outcomes: CrateRunOutcome[]): number =>
{
  return toPackageCheckResults(outcomes).filter((result) => result.state !== 'undecided').length;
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
