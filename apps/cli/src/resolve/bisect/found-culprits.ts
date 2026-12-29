import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { CrateAnswer } from '@rattlebell/proof-system/proof-system';

import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import type { BisectChange, BisectedVersion, BisectPlan, LeftOutVersion, StepVersions } from './changes.ts';
import type { BisectEndFound, BisectState, FoundChange, StateAnswer } from './search.ts';

import { describeCheckAnswer } from '../answer-text.ts';
import { listReachedPackages } from '../package-answers.ts';
import { getStepVersions, listVersionsBetween } from './changes.ts';
import { isSameState } from './search.ts';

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
  // Those of the change that differ between its last good and its first bad step.
  packages: [FoundPackage, ...FoundPackage[]];
  // Of the first state that is refused.
  unproved: CrateAnswer[];
  // The versions between the last good one and the first bad one, any of which can be the first bad one.
  leftOut: LeftOutVersion[];
};

// A change that turns the answer, on its way back to its last good step.
export type RestoredChange = {
  // The packages of the culprit, each at its last good version.
  culprits: BisectedVersion[];
  // Every package of the change that stands at another version today, those of the culprit among them.
  packages: BisectedVersion[];
};

type FoundSteps = {
  change: BisectChange;
  good: StepVersions;
  bad: StepVersions;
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

  const [crate] = listReachedPackages(record.unproved);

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

const getFoundSteps = (plan: BisectPlan, found: FoundChange): FoundSteps =>
{
  const change = plan.changes[found.index];

  if (change === undefined)
  {
    throw new Error(`The plan of the bisect holds no change ${found.index}.`);
  }

  return {
    change: change,
    good: getStepVersions(change, found.goodState[found.index]),
    bad: getStepVersions(change, found.badState[found.index]),
  };
};

// Of the packages whose version differs, each at the version of the first step.
const listMovedVersions = (from: StepVersions, to: StepVersions): BisectedVersion[] =>
{
  return [...from]
    .filter(([name, version]) => to.get(name) !== version)
    .map(([name, version]) => ({ name: name, version: version }));
};

// The versions of the steps between the two that the search stepped over, each with the step that arrives at it.
const listUnansweredVersions = (params: {
  change: BisectChange;
  found: FoundChange;
  recorded: RecordedState[];
}): LeftOutVersion[] =>
{
  const { index, goodState, badState } = params.found;

  return params.change.steps.flatMap((versions, step): LeftOutVersion[] =>
  {
    if (step <= (goodState[index] ?? 0) || step >= (badState[index] ?? 0))
    {
      return [];
    }

    const text = formatMissingVerdict(getStateRecord(params.recorded, badState.with(index, step)));

    return listMovedVersions(versions, getStepVersions(params.change, step - 1)).map(({ name, version }) =>
    {
      return { name: name, version: version, reason: { kind: 'unanswered', text: text } };
    });
  });
};

const buildFoundCulprit = (params: {
  plan: BisectPlan;
  found: FoundChange;
  recorded: RecordedState[];
}): FoundCulprit =>
{
  const { change, good, bad } = getFoundSteps(params.plan, params.found);
  const [first, ...further] = listMovedVersions(good, bad).map(({ name, version }): FoundPackage =>
  {
    return { name: name, lastGoodVersion: version, firstBadVersion: bad.get(name) ?? version };
  });

  if (first === undefined)
  {
    throw new Error('Two steps of a change of the bisect hold the same versions.');
  }

  const badRecord = getStateRecord(params.recorded, params.found.badState);
  const leftOut = [
    ...params.plan.leftOut,
    ...listUnansweredVersions({ change: change, found: params.found, recorded: params.recorded }),
  ];

  return {
    packages: [first, ...further],
    unproved: badRecord.kind === 'proved' ? badRecord.unproved : [],
    leftOut: [first, ...further].flatMap((found) =>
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

// In the order of the search.
export const listRestoredChanges = (plan: BisectPlan, found: BisectEndFound['found']): RestoredChange[] =>
{
  return found.map((foundChange) =>
  {
    const { change, good, bad } = getFoundSteps(plan, foundChange);

    return {
      culprits: listMovedVersions(good, bad),
      packages: listMovedVersions(good, getStepVersions(change, change.lastStep)),
    };
  });
};
