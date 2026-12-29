import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { CrateAnswer } from '@rattlebell/proof-system/proof-system';

import type { EarlierLockfileOrigin } from '../../lib/earlier-lockfile.ts';
import type { VersionsComparison } from '../contracts/contract-change.ts';
import type { LaterStart, LeftOutVersion } from './changes.ts';
import type { Restore } from './restore.ts';
import type { BisectState } from './search.ts';

export type BisectedVersion = {
  name: PackageName;
  version: Version;
};

type BisectStateRecordProved = {
  kind: 'proved';
  // Of each package of a change.
  versions: BisectedVersion[];
  // refused where a package is, else undecided or uncheckable where one is, else accepted.
  answer: CrateAnswer['answer']['state'];
  // The packages that are not accepted.
  unproved: CrateAnswer[];
};

type BisectStateRecordNotProved = {
  kind: 'not-proved';
  versions: BisectedVersion[];
  // Why no proof ran to an answer, as a sentence.
  reason: string;
};

export type BisectStateRecord = BisectStateRecordProved | BisectStateRecordNotProved;

export type RecordedState = {
  state: BisectState;
  record: BisectStateRecord;
};

export type FoundPackage = {
  name: PackageName;
  lastGoodVersion: Version;
  firstBadVersion: Version;
};

// A change that turns the answer.
export type FoundCulprit = {
  // Several where the packages only fit together.
  packages: [FoundPackage, ...FoundPackage[]];
  // Of the first state that is refused.
  unproved: CrateAnswer[];
  // The versions between the last good one and the first bad one, any of which can be the first bad one.
  leftOut: LeftOutVersion[];
};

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

type BisectOutcomeNothingBroken = {
  kind: 'nothing-broken';
};

// The project is refused with the earlier versions too.
type BisectOutcomeProject = {
  kind: 'project';
};

type BisectOutcomeFound = {
  kind: 'found';
  // Several fail only together.
  culprits: [Culprit, ...Culprit[]];
  // One more of these may belong to them.
  openPartners: PackageName[];
  restore: Restore;
};

type BisectOutcomeCurrentUnanswered = {
  kind: 'current-unanswered';
};

type BisectOutcomeEarlierUnanswered = {
  kind: 'earlier-unanswered';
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
  | BisectOutcomeNothingBroken
  | BisectOutcomeProject
  | BisectOutcomeFound
  | BisectOutcomeCurrentUnanswered
  | BisectOutcomeEarlierUnanswered
  | BisectOutcomeEarlierUnreachable
  | BisectOutcomePackagesUnanswered
  | BisectOutcomeInterrupted;

export type BisectResult = {
  // The one that made every proof.
  compiler: CompilerIdentity;
  earlier: EarlierLockfileOrigin;
  laterStarts: LaterStart[];
  // In the order they were tried.
  states: BisectStateRecord[];
  outcome: BisectOutcome;
};
