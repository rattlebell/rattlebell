import type { PackageAtVersion, PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { CrateAnswer } from '@rattlebell/proof-system/proof-system';

import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import type { BisectChange, BisectPlan, LeftOutVersion, StepVersions } from './bisect-plan.ts';
import type { BisectEndFound, BisectState, FoundChange, StateAnswer } from './search.ts';

import { listVersionsBetween } from '../../lib/versions-between.ts';
import { describeCheckAnswer } from '../answer-text.ts';
import { listReachedPackages } from '../package-answers.ts';
import { getStepVersions } from './bisect-plan.ts';
import { isSameState } from './search.ts';

type BisectStateRecordProved = {
  kind: 'proved';
  // Of each package of a change that the graph of the state holds.
  versions: PackageAtVersion[];
  // refused where a package is, else undecided or uncheckable where one is, else accepted.
  answer: CrateAnswer['answer']['state'];
  // The packages that are not accepted.
  unproved: CrateAnswer[];
};

type BisectStateRecordNotProved = {
  kind: 'not-proved';
  // As for a proved one, and of each package of a change for a state without a graph.
  versions: PackageAtVersion[];
  // Why no proof ran to an answer, as a sentence.
  reason: string;
};

export type BisectStateRecord = BisectStateRecordProved | BisectStateRecordNotProved;

export type RecordedState = {
  state: BisectState;
  record: BisectStateRecord;
  // Of every package of the registry that the graph of the state holds; empty for a state without a graph.
  graphVersions: PackageAtVersion[];
};

export type FoundPackage = {
  name: PackageName;
  // The last one a proof accepted without the first bad version of the change.
  lastGoodVersion: Version;
  firstBadVersion: Version;
};

// A change that turns the answer.
export type FoundCulprit = {
  // Those of the change that differ between its last good and its first bad step, then each further package, also one
  // outside the plan, that took its version in the graph with them, and that accepted graphs held at other versions
  // alone. No proof told them apart.
  packages: [FoundPackage, ...FoundPackage[]];
  // Each further package, also one outside the plan, that came into the graph with them, and that no accepted graph held
  // at any version.
  broughtAlong: PackageAtVersion[];
  // Of the first state that is refused.
  unproved: CrateAnswer[];
  // The versions between the last good one and the first bad one, any of which can be the first bad one. Of moved packages
  // alone, since the plan knows no versions of another one.
  leftOut: LeftOutVersion[];
};

// A change that turns the answer, on its way back to its last good step.
export type RestoredChange = {
  // The packages of the culprit, each at its last good version.
  culprits: PackageAtVersion[];
  // Every package of the change that stands at another version today, and each further one that took its version in the
  // graph with it, each at its last good version.
  packages: PackageAtVersion[];
  // Those without a good version to go back to, each at the version it must not keep.
  broughtAlong: PackageAtVersion[];
  // Of the other changes, each package that the last good graph holds at another version than today, at its version there.
  otherUpdates: PackageAtVersion[];
};

// Of a search that found a change.
export type FoundSearch = {
  plan: BisectPlan;
  found: BisectEndFound['found'];
  // Every state the search asked for.
  recorded: RecordedState[];
};

type FoundSteps = {
  change: BisectChange;
  good: StepVersions;
  bad: StepVersions;
};

// The packages of a culprit, before those that another culprit names as its own are left out.
type FoundPackages = Pick<FoundCulprit, 'broughtAlong'> & {
  moved: [FoundPackage, ...FoundPackage[]];
  movedAlong: FoundPackage[];
};

export const buildProvedRecord = (versions: PackageAtVersion[], crates: CrateAnswer[]): BisectStateRecordProved =>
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

const getRecordedState = (recorded: RecordedState[], state: BisectState): RecordedState =>
{
  const found = recorded.find((candidate) => isSameState(candidate.state, state));

  if (found === undefined)
  {
    throw new Error(`The bisect recorded nothing of the state ${state.join(', ')}.`);
  }

  return found;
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
const listMovedVersions = (from: StepVersions, to: StepVersions): PackageAtVersion[] =>
{
  return [...from]
    .filter(([name, version]) => to.get(name) !== version)
    .map(([name, version]) => ({ name: name, version: version }));
};

const getStep = (state: BisectState, index: number): number =>
{
  return state[index] ?? 0;
};

// The accepted states before the bad step of the found change, the nearest to its first bad state first.
const listAcceptedStates = (params: {
  search: FoundSearch;
  foundChange: FoundChange;
  name: PackageName;
}): RecordedState[] =>
{
  const { index, goodState, badState } = params.foundChange;
  const ownIndex = params.search.plan.changes.findIndex((change) => getStepVersions(change, 0).has(params.name));
  const accepted = params.search.recorded.filter(({ state, record }) =>
  {
    return recordToAnswer(record) === 'accepted' && getStep(state, index) < getStep(badState, index);
  });

  // A package outside the plan has no step of its own to measure by, so the last good state is the nearest.
  if (ownIndex === -1)
  {
    return [
      ...accepted.filter(({ state }) => isSameState(state, goodState)),
      ...accepted.filter(({ state }) => !isSameState(state, goodState)),
    ];
  }

  return accepted
    .filter(({ state }) => getStep(state, ownIndex) <= getStep(badState, ownIndex))
    .toSorted((left, right) => getStep(right.state, ownIndex) - getStep(left.state, ownIndex));
};

// Those of the package in the graphs of listAcceptedStates, in its order; empty where none holds it.
const listAcceptedVersions = (params: {
  search: FoundSearch;
  foundChange: FoundChange;
  name: PackageName;
}): Version[] =>
{
  return listAcceptedStates(params)
    .flatMap(({ graphVersions }) => graphVersions.filter(({ name }) => name === params.name))
    .map(({ version }) => version);
};

const findFoundPackages = (search: FoundSearch, foundChange: FoundChange): FoundPackages =>
{
  const { good, bad } = getFoundSteps(search.plan, foundChange);
  const [firstMoved, ...furtherMoved] = listMovedVersions(good, bad).map(({ name, version }): FoundPackage =>
  {
    const [nearestVersion] = listAcceptedVersions({ search: search, foundChange: foundChange, name: name });

    return {
      name: name,
      // The search stood at the version of the step also where the graph did not hold the package.
      lastGoodVersion: nearestVersion ?? version,
      firstBadVersion: bad.get(name) ?? version,
    };
  });

  if (firstMoved === undefined)
  {
    throw new Error('Two steps of a change of the bisect hold the same versions.');
  }

  const movedNames = new Set([firstMoved, ...furtherMoved].map(({ name }) => name));
  const goodVersions = new Map(
    getRecordedState(search.recorded, foundChange.goodState).graphVersions.map(({ name, version }) => [name, version]),
  );
  const movedAlong: FoundPackage[] = [];
  const broughtAlong: PackageAtVersion[] = [];

  for (const { name, version } of getRecordedState(search.recorded, foundChange.badState).graphVersions)
  {
    if (movedNames.has(name) || goodVersions.get(name) === version)
    {
      continue;
    }

    const acceptedVersions = listAcceptedVersions({ search: search, foundChange: foundChange, name: name });
    const [nearestVersion] = acceptedVersions;

    if (nearestVersion === undefined)
    {
      broughtAlong.push({ name: name, version: version });
    }
    // A proof that accepted the package at this version told it and the change apart.
    else if (!acceptedVersions.includes(version))
    {
      movedAlong.push({ name: name, lastGoodVersion: nearestVersion, firstBadVersion: version });
    }
  }

  return { moved: [firstMoved, ...furtherMoved], movedAlong: movedAlong, broughtAlong: broughtAlong };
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
    if (step <= getStep(goodState, index) || step >= getStep(badState, index))
    {
      return [];
    }

    const text = formatMissingVerdict(getRecordedState(params.recorded, badState.with(index, step)).record);

    return listMovedVersions(versions, getStepVersions(params.change, step - 1)).map(({ name, version }) =>
    {
      return { name: name, version: version, reason: { kind: 'unanswered', text: text } };
    });
  });
};

// Those of the package between its last good and its first bad version.
const listLeftOutVersions = (params: {
  plan: BisectPlan;
  found: FoundPackage;
  // Of the found change.
  unanswered: LeftOutVersion[];
}): LeftOutVersion[] =>
{
  const { name } = params.found;
  const known = [...params.plan.leftOut, ...params.unanswered].filter((leftOut) => leftOut.name === name);
  const stepVersions = new Set(
    params.plan.changes.flatMap((change) => change.steps).flatMap((versions) => versions.get(name) ?? []),
  );

  known.forEach(({ version }) => stepVersions.delete(version));

  const notHeld = [...stepVersions].map((version): LeftOutVersion =>
  {
    return { name: name, version: version, reason: { kind: 'not-held' } };
  });

  return listVersionsBetween([...known, ...notHeld], {
    from: params.found.lastGoodVersion,
    to: params.found.firstBadVersion,
  });
};

const buildFoundCulprit = (search: FoundSearch, foundChange: FoundChange): FoundCulprit =>
{
  const { moved, movedAlong, broughtAlong } = findFoundPackages(search, foundChange);
  // Those of another change at fault stand as a culprit of their own.
  const otherNames = new Set(
    search.found
      .filter((other) => other !== foundChange)
      .flatMap((other) => [...getFoundSteps(search.plan, other).bad.keys()]),
  );
  const packages: FoundCulprit['packages'] = [...moved, ...movedAlong.filter(({ name }) => !otherNames.has(name))];
  const badRecord = getRecordedState(search.recorded, foundChange.badState).record;
  const unanswered = listUnansweredVersions({
    change: getFoundSteps(search.plan, foundChange).change,
    found: foundChange,
    recorded: search.recorded,
  });

  return {
    packages: packages,
    broughtAlong: broughtAlong.filter(({ name }) => !otherNames.has(name)),
    unproved: badRecord.kind === 'proved' ? badRecord.unproved : [],
    leftOut: packages.flatMap((found) =>
    {
      return listLeftOutVersions({ plan: search.plan, found: found, unanswered: unanswered });
    }),
  };
};

// In the order of the search.
export const listFoundCulprits = (search: FoundSearch): [FoundCulprit, ...FoundCulprit[]] =>
{
  const [first, ...further] = search.found;

  return [buildFoundCulprit(search, first), ...further.map((found) => buildFoundCulprit(search, found))];
};

const toGoodVersion = (found: FoundPackage): PackageAtVersion =>
{
  return { name: found.name, version: found.lastGoodVersion };
};

const listOtherUpdates = (search: FoundSearch, foundChange: FoundChange): PackageAtVersion[] =>
{
  const { state, graphVersions } = getRecordedState(search.recorded, foundChange.goodState);
  const heldNames = new Set(graphVersions.map(({ name }) => name));

  return search.plan.changes
    .flatMap((change, i) =>
    {
      return i === foundChange.index
        ? []
        : listMovedVersions(getStepVersions(change, state[i]), getStepVersions(change, change.lastStep));
    })
    .filter(({ name }) => heldNames.has(name));
};

// In the order of the search.
export const listRestoredChanges = (search: FoundSearch): RestoredChange[] =>
{
  return search.found.map((foundChange) =>
  {
    const { change, good } = getFoundSteps(search.plan, foundChange);
    // With those another culprit names as its own too, since one change that goes back must take each of them along.
    const { moved, movedAlong, broughtAlong } = findFoundPackages(search, foundChange);
    const goodVersions = new Map(
      [
        // Also of a package that moves on only behind the first bad step.
        ...listMovedVersions(good, getStepVersions(change, change.lastStep)),
        ...[...moved, ...movedAlong].map(toGoodVersion),
      ].map(({ name, version }) => [name, version]),
    );

    return {
      culprits: buildFoundCulprit(search, foundChange).packages.map(toGoodVersion),
      packages: [...goodVersions].map(([name, version]) => ({ name: name, version: version })),
      broughtAlong: broughtAlong,
      otherUpdates: listOtherUpdates(search, foundChange),
    };
  });
};
