import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { CrateAnswer } from '@rattlebell/proof-system/proof-system';

import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import type { EarlierLockfileOrigin } from '../../lib/earlier-lockfile.ts';
import type { VersionsComparison } from '../contracts/contract-change.ts';
import type { BisectChange, BisectPlan, LaterStart, LeftOutVersion } from './changes.ts';
import type { Restore } from './restore.ts';
import type { BisectEnd, BisectEndFound, BisectState, FoundChange, StateAnswer } from './search.ts';

import { INTERRUPTED_EXIT_STATUS } from '../../lib/interrupted-exit-status.ts';
import { describeCheckAnswer } from '../answer-text.ts';
import { isUnreachedPackage } from '../package-answers.ts';
import { listVersionsBetween } from './changes.ts';
import { isSameState } from './search.ts';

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

export const buildProvedRecord = (versions: BisectedVersion[], crates: CrateAnswer[]): BisectStateRecordProved =>
{
  const unproved = crates.filter((crate) => crate.answer.state !== 'accepted');
  const deciding = unproved.find((crate) => crate.answer.state === 'refused') ?? unproved[0];

  return { kind: 'proved', versions: versions, answer: deciding?.answer.state ?? 'accepted', unproved: unproved };
};

export const recordToAnswer = (record: BisectStateRecord): StateAnswer =>
{
  if (record.kind === 'not-proved')
  {
    return 'none';
  }

  switch (record.answer)
  {
    case 'accepted':
    case 'refused':
      return record.answer;
    case 'undecided':
    case 'uncheckable':
      return 'none';
  }
};

const formatMissingVerdict = (record: BisectStateRecord): string =>
{
  if (record.kind === 'not-proved')
  {
    return record.reason;
  }

  const crate = record.unproved.find((unproved) => !isUnreachedPackage(unproved)) ?? record.unproved[0];

  if (crate === undefined)
  {
    throw new Error('A state without a verdict lists no package without one.');
  }

  return `${formatPackageVersionDisplayName(crate.name, crate.version)} is ${
    describeCheckAnswer(crate.answer).clause
  }.`;
};

const getStateRecord = (recorded: RecordedState[], state: BisectState): BisectStateRecord =>
{
  const found = recorded.find((candidate) => isSameState(candidate.state, state));

  if (found === undefined)
  {
    throw new Error(`The bisect recorded nothing of the state ${state.join(', ')}.`);
  }

  return found.record;
};

// The versions of the first package of the change that the search stepped over between the two states.
const listUnansweredVersions = (params: {
  change: BisectChange;
  found: FoundChange;
  recorded: RecordedState[];
}): LeftOutVersion[] =>
{
  const { index, goodState, badState } = params.found;
  const [lead] = params.change.packages;

  return params.change.leadVersions.flatMap((version, step): LeftOutVersion[] =>
  {
    if (step <= (goodState[index] ?? 0) || step >= (badState[index] ?? 0))
    {
      return [];
    }

    const record = getStateRecord(params.recorded, badState.with(index, step));

    return [{
      name: lead.name,
      version: version,
      reason: { kind: 'unanswered', text: formatMissingVerdict(record) },
    }];
  });
};

const findRecordedVersion = (record: BisectStateRecord, name: PackageName): Version | null =>
{
  return record.versions.find((candidate) => candidate.name === name)?.version ?? null;
};

const buildFoundCulprit = (params: {
  plan: BisectPlan;
  found: FoundChange;
  recorded: RecordedState[];
}): FoundCulprit =>
{
  const { index, goodState, badState } = params.found;
  const change = params.plan.changes[index];
  const lastGoodVersion = change?.leadVersions[goodState[index] ?? 0];
  const firstBadVersion = change?.leadVersions[badState[index] ?? 0];

  if (change === undefined || lastGoodVersion === undefined || firstBadVersion === undefined)
  {
    throw new Error(`The plan of the bisect holds no change ${index} with the steps the search found.`);
  }

  const [lead, ...others] = change.packages;
  const goodRecord = getStateRecord(params.recorded, goodState);
  const badRecord = getStateRecord(params.recorded, badState);
  const packages: FoundCulprit['packages'] = [
    { name: lead.name, lastGoodVersion: lastGoodVersion, firstBadVersion: firstBadVersion },
    ...others.flatMap(({ name }): FoundPackage[] =>
    {
      const goodVersion = findRecordedVersion(goodRecord, name);
      const badVersion = findRecordedVersion(badRecord, name);

      return goodVersion === null || badVersion === null || goodVersion === badVersion
        ? []
        : [{ name: name, lastGoodVersion: goodVersion, firstBadVersion: badVersion }];
    }),
  ];
  const leftOut = [
    ...params.plan.leftOut,
    ...listUnansweredVersions({ change: change, found: params.found, recorded: params.recorded }),
  ];

  return {
    packages: packages,
    unproved: badRecord.kind === 'proved' ? badRecord.unproved : [],
    leftOut: packages.flatMap((found) =>
    {
      return listVersionsBetween(
        leftOut.filter(({ name }) => name === found.name),
        { from: found.lastGoodVersion, to: found.firstBadVersion },
      );
    }),
  };
};

// In the order of the search.
export const listFoundCulprits = (params: {
  plan: BisectPlan;
  found: BisectEndFound['found'];
  // Every state the search asked for.
  recorded: RecordedState[];
}): [FoundCulprit, ...FoundCulprit[]] =>
{
  const [first, ...further] = params.found;

  return [
    buildFoundCulprit({ ...params, found: first }),
    ...further.map((found) => buildFoundCulprit({ ...params, found: found })),
  ];
};

// Of every package of the changes, such as those of openPartners.
export const listChangeNames = (plan: BisectPlan, indexes: number[]): PackageName[] =>
{
  return indexes.flatMap((index) => plan.changes[index]?.packages.map(({ name }) => name) ?? []);
};

// Of a search that found no change; one that did ends with what the run knows of it beside the states.
export const bisectEndToOutcome = (
  plan: BisectPlan,
  end: Exclude<BisectEnd, BisectEndFound>,
): Exclude<BisectOutcome, BisectOutcomeFound | BisectOutcomeInterrupted> =>
{
  switch (end.kind)
  {
    case 'current-accepted':
      return { kind: 'nothing-broken' };
    case 'current-unanswered':
      return { kind: 'current-unanswered' };
    case 'base-refused':
      return { kind: plan.laterStarts.length === 0 ? 'project' : 'earlier-unreachable' };
    case 'base-unanswered':
      return { kind: 'earlier-unanswered' };
    case 'changes-unanswered':
      return { kind: 'packages-unanswered', names: listChangeNames(plan, end.indexes) };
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
