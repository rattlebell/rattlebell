import type { ChildProcessEnd } from '@rattlebell/child-process/child-process';
import type { CheckCommandPackage } from '@rattlebell/contract/command-json';
import type { PackageName } from '@rattlebell/contract/names';
import type { OpenAssumption, PlatformCheckRefusal, PlatformCheckStep } from '@rattlebell/contract/platform-checks';
import type { BuildEventStderr, BuildEventSummary } from './build-events.ts';
import type { CheckCrate, CheckTarget } from './check-plan.ts';

import { archivePathSchema } from '@rattlebell/contract/archive-paths';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import {
  PLATFORM_CHECK_ASSUMPTION_MAX_COUNT,
  PLATFORM_CHECK_ASSUMPTION_NAME_MAX_LENGTH,
  PLATFORM_CHECK_GOAL_MAX_LENGTH,
} from '@rattlebell/contract/limits';
import { assumptionNameRefusedCharacters, platformCheckStepSchema } from '@rattlebell/contract/platform-checks';

import { getCrateDeclarations } from './bodies-file.ts';
import { isCrateSourcePath } from './check-plan.ts';
import { findVerdictAssumptions } from './open-assumptions.ts';

// The most characters of a diagnostic a result carries; the shell reads at most this many of each stderr file.
export const DIAGNOSTIC_MAX_LENGTH = 16_000;

// The code Bazel exits with after an interrupt.
export const BAZEL_INTERRUPTED_EXIT_CODE = 8;

// An end of the run of Bazel other than its timeout.
export type BazelRunEnd = Exclude<ChildProcessEnd, { kind: 'timed-out'; }>;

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

type TargetRunOutcomeStepFailed = {
  kind: 'step-failed';
  mnemonic: string;
  spawnCode: string | null;
  exitCode: number;
  // The stderr text of the action; null when it printed none or the shell could not read it.
  diagnostic: string | null;
};

type TargetRunOutcomeNotBuilt = {
  kind: 'not-built';
  cause: TargetNotBuiltCause;
};

// What the run of Bazel did with one target of a crate.
export type TargetRunOutcome = TargetRunOutcomeBuilt | TargetRunOutcomeStepFailed | TargetRunOutcomeNotBuilt;

// What the run of Bazel did with one crate.
export type CrateRunOutcome = {
  crate: CheckCrate;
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

// What the check says of a package, without which package that is.
type PackageCheckDecision =
  | Omit<PackageCheckResultAccepted, 'name' | 'version'>
  | Omit<PackageCheckResultRefused, 'name' | 'version'>
  | Omit<PackageCheckResultUndecided, 'name' | 'version'>;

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

const toTargetRunOutcome = (params: {
  target: CheckTarget;
  // The crates the target waits for whose own target was not built.
  unbuiltDependencyNames: PackageName[];
  events: BuildEventSummary;
  runEnd: ChildProcessEnd;
  diagnostics: Record<string, string>;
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
      diagnostic: findActionDiagnostic({ stderr: failedAction.stderr, diagnostics: params.diagnostics }),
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
  crate: CheckCrate;
  events: BuildEventSummary;
  runEnd: ChildProcessEnd;
  diagnostics: Record<string, string>;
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

  const toOutcome = (target: CheckTarget): TargetRunOutcome =>
  {
    return toTargetRunOutcome({
      target: target,
      unbuiltDependencyNames: unbuiltDependencyNames,
      events: params.events,
      runEnd: params.runEnd,
      diagnostics: params.diagnostics,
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
  crates: CheckCrate[];
  events: BuildEventSummary;
  runEnd: ChildProcessEnd;
  // The text of each stderr file of a failed action by its URI; a file the shell could not read has no entry.
  diagnostics: Record<string, string>;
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
      diagnostics: params.diagnostics,
      declarations: params.declarations,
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

// The contract bounds a goal and a name by UTF-16 code units; a text past the bound is cut, one unit earlier where the
// cut would split a surrogate pair, so a long one still refuses.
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

  return {
    goal: cutToContract(goal.text, PLATFORM_CHECK_GOAL_MAX_LENGTH),
    place: { path: path, line: line, column: column },
  };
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

// A shell, a container, and Bazel answer 128 plus the number of the signal that ended a program.
const isSignalDeathExitCode = (exitCode: number): boolean =>
{
  return exitCode >= 128;
};

// Rattle ends a refusal by exiting itself with a code other than 0, as the runs with a failed verdict showed. Another
// spawn code is a crash or a kill of the prover.
const isProofRefusalExit = (outcome: TargetRunOutcomeStepFailed): boolean =>
{
  return outcome.spawnCode === 'NON_ZERO_EXIT' && outcome.exitCode >= 1 && !isSignalDeathExitCode(outcome.exitCode);
};

// The proving step that said no; null for a step that proves nothing, and for one that did not end by itself.
const findRefusingStep = (outcome: TargetRunOutcomeStepFailed): PlatformCheckStep | null =>
{
  return isProofRefusalExit(outcome) ? findProvingStep(outcome.mnemonic) : null;
};

// What the failed verdict of a target names as open; empty for every other outcome.
const findOutcomeAssumptions = (outcome: TargetRunOutcome, crateNames: PackageName[]): OpenAssumption[] =>
{
  if (outcome.kind !== 'step-failed' || findRefusingStep(outcome) !== 'verdict' || outcome.diagnostic === null)
  {
    return [];
  }

  return findVerdictAssumptions({ text: outcome.diagnostic, crateNames: crateNames });
};

const decideStepFailed = (outcome: TargetRunOutcomeStepFailed, bazelPackage: string): PackageCheckDecision =>
{
  const step = findRefusingStep(outcome);

  if (step === null)
  {
    return {
      state: 'undecided',
      cause: { kind: 'step-failed', mnemonic: outcome.mnemonic, diagnostic: outcome.diagnostic },
    };
  }

  const refusedGoal = outcome.diagnostic === null ? null : findRefusedGoal(outcome.diagnostic, bazelPackage);

  if (refusedGoal === null)
  {
    return { state: 'undecided', cause: { kind: 'refusal-unread', step: step, diagnostic: outcome.diagnostic } };
  }

  return {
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
      const refusedDependency = dependencyResults
        .filter((result) => result.state === 'refused')
        .toSorted((left, right) => compareCodeUnits(left.name, right.name))
        .at(0);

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

// Whether Bazel ended by itself before it decided a crate, so another build may decide it. An interrupt and a death by a
// signal come from outside the build, which another one would meet again.
export const hasCrateLeftOpen = (outcomes: CrateRunOutcome[]): boolean =>
{
  return outcomes.some((outcome) =>
  {
    const decidingOutcome = getDecidingOutcome(outcome);

    if (decidingOutcome.kind !== 'not-built' || decidingOutcome.cause.kind !== 'bazel-ended')
    {
      return false;
    }

    const end = decidingOutcome.cause.end;

    return end.kind === 'exited' && end.exitCode !== BAZEL_INTERRUPTED_EXIT_CODE
      && !isSignalDeathExitCode(end.exitCode);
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
  const declaredAssumptions = isOwnTargetBuilt ? params.outcome.declarations ?? [] : [];
  const assumptions = cutAssumptionsToContract([
    ...findOutcomeAssumptions(decidingOutcome, params.crateNames),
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
      return decideStepFailed(decidingOutcome, params.outcome.crate.ownTarget.bazelPackage);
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
