import type { ChildProcessEnd } from '@rattlebell/child-process/child-process';
import type { CheckCommandPackage } from '@rattlebell/contract/command-json';
import type { PackageName } from '@rattlebell/contract/names';
import type { OpenAssumption, PlatformCheckRefusal, PlatformCheckStep } from '@rattlebell/contract/platform-checks';
import type { BuildEventStderr, BuildEventSummary } from './build-events.ts';
import type { CheckCrate, CheckTarget } from './check-plan.ts';
import type { DeclaredExternItems } from './open-assumptions.ts';

import { archivePathSchema } from '@rattlebell/contract/archive-paths';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import {
  PLATFORM_CHECK_ASSUMPTION_MAX_COUNT,
  PLATFORM_CHECK_ASSUMPTION_NAME_MAX_LENGTH,
  PLATFORM_CHECK_GOAL_MAX_LENGTH,
} from '@rattlebell/contract/limits';
import { platformCheckStepSchema } from '@rattlebell/contract/platform-checks';

import { isCrateSourcePath } from './check-plan.ts';
import { findVerdictAssumptions } from './open-assumptions.ts';

// The most characters of a diagnostic a result carries; the shell reads at most this many of each stderr file.
export const DIAGNOSTIC_MAX_LENGTH = 16_000;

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
  name: PackageName;
  ownOutcome: TargetRunOutcome;
  // Decides the crate once its own target built; the crates above wait for the own target alone.
  verdictOutcome: TargetRunOutcome;
  // What a library declares and nothing proves, which its verdict passes over where nothing uses it. Null for a program,
  // which no other crate links, so its verdict decides alone.
  declarations: DeclaredExternItems | null;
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

export type BodiesFile = {
  // Its name in the build events.
  name: string;
  crateName: string;
};

// The crate global of the library of Rattle declares its allocator in an extern "Rattle" block, so a reader that finds
// no declaration in it cannot read the bodies files of this Rattle.
const GLOBAL_BODIES_FILE: BodiesFile = {
  name: 'external/rattle+/library/global/global.rtb',
  crateName: 'global',
};

const buildBodiesFile = (crate: CheckCrate): BodiesFile =>
{
  return { name: `${crate.ownTarget.bazelPackage}/${crate.name}.rtb`, crateName: crate.name };
};

// The bodies files whose declarations the outcomes of the crates need.
export const listCheckBodiesFiles = (crates: CheckCrate[]): BodiesFile[] =>
{
  return [GLOBAL_BODIES_FILE, ...crates.filter((crate) => crate.kind === 'library').map(buildBodiesFile)];
};

const getCrateDeclarations = (params: {
  crate: CheckCrate;
  declarations: Record<string, DeclaredExternItems>;
}): DeclaredExternItems | null =>
{
  if (params.crate.kind === 'program')
  {
    return null;
  }

  const globalDeclarations = params.declarations[GLOBAL_BODIES_FILE.name];
  const isReaderProven = globalDeclarations?.kind === 'read' && globalDeclarations.items.length > 0;
  const crateDeclarations = params.declarations[buildBodiesFile(params.crate).name];

  if (!isReaderProven || crateDeclarations === undefined)
  {
    return { kind: 'unreadable' };
  }

  return crateDeclarations;
};

const toCrateRunOutcome = (params: {
  crate: CheckCrate;
  events: BuildEventSummary;
  runEnd: ChildProcessEnd;
  diagnostics: Record<string, string>;
  declarations: Record<string, DeclaredExternItems>;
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
    name: params.crate.name,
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
  // What each of the listed bodies files declares, by its name; a file the shell could not read has no entry.
  declarations: Record<string, DeclaredExternItems>;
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
  // What the name of the contract refuses: control characters and lone surrogates.
  const printableName = name.replaceAll(/[\p{Cc}\p{Cs}]/gu, '');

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

// Rattle ends a refusal by exiting itself with a code from 1 to 127, as the runs with a failed verdict showed. A code
// from 128 is a death by a signal, and another spawn code a crash or a kill of the prover.
const isProofRefusalExit = (outcome: TargetRunOutcomeStepFailed): boolean =>
{
  return outcome.spawnCode === 'NON_ZERO_EXIT' && outcome.exitCode >= 1 && outcome.exitCode <= 127;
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

const toStepFailedCheckResult = (params: {
  crate: CheckCrate;
  outcome: TargetRunOutcomeStepFailed;
}): PackageCheckResult =>
{
  const step = findRefusingStep(params.outcome);

  if (step === null)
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
    : findRefusedGoal(params.outcome.diagnostic, params.crate.ownTarget.bazelPackage);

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
  cause: TargetNotBuiltCause;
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
  // Every crate of the check.
  crateNames: PackageName[];
  resultsBelow: Map<PackageName, PackageCheckResult>;
}): PackageCheckResult =>
{
  const { ownOutcome, verdictOutcome, declarations } = params.outcome;
  const isOwnTargetBuilt = ownOutcome.kind === 'built';
  const decidingOutcome = isOwnTargetBuilt ? verdictOutcome : ownOutcome;
  const declaredItems = isOwnTargetBuilt && declarations?.kind === 'read' ? declarations.items : [];
  const assumptions = cutAssumptionsToContract([
    ...findOutcomeAssumptions(decidingOutcome, params.crateNames),
    ...declaredItems,
  ]);

  if (assumptions.length > 0)
  {
    return {
      name: params.crate.name,
      version: params.crate.version,
      state: 'refused',
      refusal: { kind: 'assumption-open', assumptions: assumptions },
    };
  }

  switch (decidingOutcome.kind)
  {
    case 'built':
    {
      if (declarations?.kind === 'unreadable')
      {
        return {
          name: params.crate.name,
          version: params.crate.version,
          state: 'undecided',
          cause: { kind: 'declarations-unread' },
        };
      }

      return { name: params.crate.name, version: params.crate.version, state: 'accepted' };
    }
    case 'step-failed':
    {
      return toStepFailedCheckResult({ crate: params.crate, outcome: decidingOutcome });
    }
    case 'not-built':
    {
      return toNotBuiltCheckResult({
        crate: params.crate,
        cause: decidingOutcome.cause,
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
  const crateNames = params.crates.map((crate) => crate.name);
  const results = new Map<PackageName, PackageCheckResult>();

  for (const crate of params.crates)
  {
    const outcome = params.outcomes.find((candidate) => candidate.name === crate.name);

    if (outcome === undefined)
    {
      throw new Error(`The run of the check holds no outcome for the crate ${crate.name}.`);
    }

    const result = toPackageCheckResult({
      crate: crate,
      outcome: outcome,
      crateNames: crateNames,
      resultsBelow: results,
    });

    results.set(crate.name, result);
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
