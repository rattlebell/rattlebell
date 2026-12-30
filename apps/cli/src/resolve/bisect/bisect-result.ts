import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { PackageName } from '@rattlebell/contract/names';

import type { EarlierLockfileOrigin } from '../../lib/earlier-lockfile.ts';
import type { VersionsComparison } from '../contracts/versions-comparison.ts';
import type { BisectPlan, ReplacedStart } from './bisect-plan.ts';
import type { BisectStateRecord, FoundCulprit, FoundPackage } from './found-culprits.ts';
import type { Restore } from './restore.ts';
import type {
  BisectEndCurrentUnanswered,
  BisectEndEarlierUnanswered,
  BisectEndFound,
  BisectEndNothingBroken,
  BisectEndWithoutFind,
} from './search.ts';

import { INTERRUPTED_EXIT_STATUS } from '../../lib/interrupted-exit-status.ts';
import { getStepVersions } from './bisect-plan.ts';

type CulpritComparisonCompared = VersionsComparison & {
  kind: 'compared';
};

type CulpritComparisonNotCompared = {
  kind: 'not-compared';
  // A sentence.
  reason: string;
};

export type CulpritComparison = CulpritComparisonCompared | CulpritComparisonNotCompared;

export type CulpritPackage = FoundPackage & {
  // What bell diff says about the two versions.
  comparison: CulpritComparison;
};

export type Culprit = Omit<FoundCulprit, 'packages'> & {
  packages: [CulpritPackage, ...CulpritPackage[]];
};

// No update is at fault.
type BisectOutcomeProject = {
  kind: 'project';
  // Where one did, the project is refused with the earlier versions too.
  hasMovedPackages: boolean;
};

export type BisectOutcomeFound = {
  kind: 'found';
  // Several fail only together.
  culprits: [Culprit, ...Culprit[]];
  // One more of these may belong to them.
  openPartners: PackageName[];
  restore: Restore;
};

// The project is refused at its start, and a package could not start at the version of the earlier lockfile, so nothing
// says how the project stood with it.
type BisectOutcomeEarlierUnreachable = {
  kind: 'earlier-unreachable';
};

type BisectOutcomePackagesUnanswered = {
  kind: 'packages-unanswered';
  // Those it can still be.
  names: PackageName[];
};

type BisectOutcomeInterrupted = {
  kind: 'interrupted';
};

export type BisectOutcome =
  | BisectEndNothingBroken
  | BisectOutcomeProject
  | BisectOutcomeFound
  | BisectEndCurrentUnanswered
  | BisectEndEarlierUnanswered
  | BisectOutcomeEarlierUnreachable
  | BisectOutcomePackagesUnanswered
  | BisectOutcomeInterrupted;

export type BisectResult = {
  // The one that made every proof.
  compiler: CompilerIdentity;
  earlier: EarlierLockfileOrigin;
  replacedStarts: ReplacedStart[];
  // In the order they were tried.
  states: BisectStateRecord[];
  outcome: BisectOutcome;
};

// Of every package of the changes.
export const listChangeNames = (plan: BisectPlan, indexes: number[]): PackageName[] =>
{
  return indexes.flatMap((index) =>
  {
    const change = plan.changes[index];

    return change === undefined ? [] : [...getStepVersions(change, 0).keys()];
  });
};

// A partner the culprits name already, since it came into the graph with one of them, is no open one.
export const listOpenPartnerNames = (params: {
  plan: BisectPlan;
  end: BisectEndFound;
  culprits: FoundCulprit[];
}): PackageName[] =>
{
  const namedNames = new Set(params.culprits.flatMap(({ packages, broughtAlong }) =>
  {
    return [...packages, ...broughtAlong].map(({ name }) => name);
  }));

  return listChangeNames(params.plan, params.end.openPartners).filter((name) => !namedNames.has(name));
};

// Of a search that found no change; one that did ends with what the run knows of it beside the states.
export const bisectEndToOutcome = (
  plan: BisectPlan,
  end: BisectEndWithoutFind,
): Exclude<BisectOutcome, BisectOutcomeFound | BisectOutcomeInterrupted> =>
{
  switch (end.kind)
  {
    case 'base-refused':
      return plan.replacedStarts.length === 0
        ? { kind: 'project', hasMovedPackages: plan.changes.length > 0 }
        : { kind: 'earlier-unreachable' };
    case 'changes-unanswered':
      return { kind: 'packages-unanswered', names: listChangeNames(plan, end.indexes) };
    case 'nothing-broken':
    case 'current-unanswered':
    case 'earlier-unanswered':
      return end;
  }
};

export const getBisectExitStatus = (result: BisectResult): number =>
{
  switch (result.outcome.kind)
  {
    case 'nothing-broken':
      return 0;
    case 'found':
      return 2;
    case 'current-unanswered':
    case 'earlier-unanswered':
    case 'earlier-unreachable':
    case 'packages-unanswered':
      return 3;
    case 'project':
      return 4;
    case 'interrupted':
      return INTERRUPTED_EXIT_STATUS;
  }
};
