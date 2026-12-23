import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { PackageName } from '@rattlebell/contract/names';
import type { PlatformCheckRefusal } from '@rattlebell/contract/platform-checks';
import type { Version } from '@rattlebell/contract/versions';

import type { CrateRunOutcomeStepFailed, PackageCheckUndecidedCause } from '../check-outcome.ts';
import type { CheckCrate } from '../check-plan.ts';
import type { DirectStep } from './plan.ts';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';

import { DIAGNOSTIC_MAX_LENGTH, toStepFailedCheckResult } from '../check-outcome.ts';

type DirectStepEndSucceeded = {
  kind: 'succeeded';
};

type DirectStepEndFailed = {
  kind: 'failed';
  outcome: ChildProcessOutcome;
  stderrText: string;
  // The first output the step left out though it exited with 0; null when it did not come to that.
  missingOutputPath: string | null;
};

// The step never ran, since one it needs did not succeed.
type DirectStepEndSkipped = {
  kind: 'skipped';
};

export type DirectStepEndStopped = {
  kind: 'stopped';
  by: 'timeout' | 'interrupt';
};

export type DirectStepEnd = DirectStepEndSucceeded | DirectStepEndFailed | DirectStepEndSkipped | DirectStepEndStopped;

type LocalCheckCauseNotComparable = {
  kind: 'not-comparable';
  // Why the direct route leaves the crate to Bazel.
  reason: string;
};

type LocalCheckCauseInterrupted = {
  kind: 'interrupted';
};

export type LocalCheckUndecidedCause =
  | Exclude<PackageCheckUndecidedCause, { kind: 'bazel-ended'; }>
  | LocalCheckCauseNotComparable
  | LocalCheckCauseInterrupted;

type LocalCheckIdentity = {
  name: PackageName;
  version: Version;
};

// The states carry other names than those of a check through Bazel, so neither a person nor a program takes one for the
// other: a package the direct route proves is no accepted one.
export type LocalCheckPackage =
  | LocalCheckIdentity & { state: 'passed-locally'; }
  | LocalCheckIdentity & { state: 'refused-locally'; refusal: PlatformCheckRefusal; }
  | LocalCheckIdentity & { state: 'undecided'; cause: LocalCheckUndecidedCause; };

const toFailedOutcome = (step: DirectStep, end: DirectStepEndFailed, name: PackageName): CrateRunOutcomeStepFailed =>
{
  const hasExited = end.outcome.kind === 'exited' && end.missingOutputPath === null;
  const diagnostic = end.missingOutputPath === null
    ? end.stderrText
    : `${end.stderrText}The step exited with 0 and left no ${end.missingOutputPath}.`;

  return {
    name: name,
    kind: 'step-failed',
    mnemonic: step.mnemonic,
    // Only a program that exited by itself refused; as Bazel names it.
    spawnCode: hasExited ? 'NON_ZERO_EXIT' : null,
    exitCode: end.outcome.kind === 'exited' ? end.outcome.exitCode : 0,
    diagnostic: diagnostic.slice(0, DIAGNOSTIC_MAX_LENGTH),
  };
};

const toUndecided = (crate: CheckCrate, cause: LocalCheckUndecidedCause): LocalCheckPackage =>
{
  return { name: crate.name, version: crate.version, state: 'undecided', cause: cause };
};

const toFailedPackage = (crate: CheckCrate, outcome: CrateRunOutcomeStepFailed): LocalCheckPackage =>
{
  const result = toStepFailedCheckResult({ crate: crate, outcome: outcome });

  if (result.state === 'refused')
  {
    return { name: crate.name, version: crate.version, state: 'refused-locally', refusal: result.refusal };
  }

  if (result.cause.kind === 'bazel-ended')
  {
    throw new Error('A failed step of the direct check names an end of Bazel.');
  }

  return toUndecided(crate, result.cause);
};

const findDependencyResult = (
  crate: CheckCrate,
  resultsBelow: Map<PackageName, LocalCheckPackage>,
): LocalCheckPackage | null =>
{
  const unprovedBelow = crate.dependencyNames.map((name) =>
  {
    const result = resultsBelow.get(name);

    if (result === undefined)
    {
      throw new Error(`The crate ${crate.name} stands before its dependency ${name} in the direct check.`);
    }

    return result;
  }).filter((result) => result.state !== 'passed-locally');

  if (unprovedBelow.length === 0)
  {
    return null;
  }

  const refused = unprovedBelow
    .filter((result) => result.state === 'refused-locally')
    .toSorted((left, right) => compareCodeUnits(left.name, right.name))
    .at(0);

  if (refused !== undefined)
  {
    return {
      name: crate.name,
      version: crate.version,
      state: 'refused-locally',
      refusal: { kind: 'dependency-refused', name: refused.name, version: refused.version },
    };
  }

  return toUndecided(crate, { kind: 'dependency-undecided', names: unprovedBelow.map((result) => result.name) });
};

const toLocalCheckPackage = (params: {
  crate: CheckCrate;
  steps: DirectStep[];
  ends: Map<string, DirectStepEnd>;
  doubt: string | null;
  resultsBelow: Map<PackageName, LocalCheckPackage>;
}): LocalCheckPackage =>
{
  const { crate } = params;

  if (params.doubt !== null)
  {
    return toUndecided(crate, { kind: 'not-comparable', reason: params.doubt });
  }

  const ends = params.steps.map((step) => ({ step: step, end: params.ends.get(step.id) }));

  for (const { step, end } of ends)
  {
    if (end?.kind === 'failed')
    {
      return toFailedPackage(crate, toFailedOutcome(step, end, crate.name));
    }
  }

  const dependencyResult = findDependencyResult(crate, params.resultsBelow);

  if (dependencyResult !== null)
  {
    return dependencyResult;
  }

  // Every step has to have run and succeeded: a plan without a step proves nothing.
  if (ends.length > 0 && ends.every(({ end }) => end?.kind === 'succeeded'))
  {
    return { name: crate.name, version: crate.version, state: 'passed-locally' };
  }

  const isTimedOut = ends.some(({ end }) => end?.kind === 'stopped' && end.by === 'timeout');

  return toUndecided(crate, { kind: isTimedOut ? 'timed-out' : 'interrupted' });
};

// The results of a check that something stopped before its first step.
export const toStoppedPackages = (crates: CheckCrate[], end: DirectStepEndStopped): LocalCheckPackage[] =>
{
  return crates.map((crate) => toUndecided(crate, { kind: end.by === 'timeout' ? 'timed-out' : 'interrupted' }));
};

// One result per crate, in the order of the crates, each after its dependencies.
export const toLocalCheckPackages = (params: {
  crates: CheckCrate[];
  steps: DirectStep[];
  // The end of each step by its id.
  ends: Map<string, DirectStepEnd>;
  // Why a crate got no steps, by its name.
  doubts: Map<PackageName, string>;
}): LocalCheckPackage[] =>
{
  const results = new Map<PackageName, LocalCheckPackage>();

  for (const crate of params.crates)
  {
    results.set(
      crate.name,
      toLocalCheckPackage({
        crate: crate,
        steps: params.steps.filter((step) => step.crateName === crate.name),
        ends: params.ends,
        doubt: params.doubts.get(crate.name) ?? null,
        resultsBelow: results,
      }),
    );
  }

  return [...results.values()];
};

// As the check through Bazel exits: 2 for a refusal, 3 for an undecided package without one, else 0.
export const getLocalCheckExitStatus = (packages: LocalCheckPackage[]): 0 | 2 | 3 =>
{
  if (packages.some((result) => result.state === 'refused-locally'))
  {
    return 2;
  }

  return packages.every((result) => result.state === 'passed-locally') ? 0 : 3;
};
