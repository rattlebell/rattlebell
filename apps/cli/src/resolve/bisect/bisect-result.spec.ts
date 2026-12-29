import { describe, expect, it } from 'vitest';

import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import type { BisectedVersion, BisectOutcome, BisectStateRecord, RecordedState } from './bisect-result.ts';
import type { BisectChange, BisectPlan } from './changes.ts';
import type { BisectEnd, BisectEndFound } from './search.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { specCompiler } from '@rattlebell/contract/package-document.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';

import {
  buildSpecCrateAnswer,
  buildSpecGoalsAnswer,
  specAcceptedAnswer,
  specDependencyRefusedAnswer,
  specOpenGoal,
} from '../../testing/proof-system.ts';
import {
  bisectEndToOutcome,
  buildProvedRecord,
  getBisectExitStatus,
  listChangeNames,
  listFoundCulprits,
  recordToAnswer,
} from './bisect-result.ts';

const timedOutAnswer: CheckAnswer = { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 60 } };
const notReachedAnswer: CheckAnswer = { state: 'undecided', cause: { kind: 'not-reached' } };
const uncheckableAnswer: CheckAnswer = {
  state: 'uncheckable',
  cause: { kind: 'setting-unsupported', settings: ['axiom'] },
};

const parseName = (name: string): PackageName =>
{
  return packageNameSchema.parse(name);
};

const parseVersion = (version: string): Version =>
{
  return versionSchema.parse(version);
};

const buildVersions = (versions: Record<string, string>): BisectedVersion[] =>
{
  return Object.entries(versions).map(([name, version]) =>
  {
    return { name: parseName(name), version: parseVersion(version) };
  });
};

const buildMovedPackage = (name: string, leftVersion: string, tookVersion: string): BisectChange['packages'][number] =>
{
  return {
    kind: 'moved',
    name: parseName(name),
    leftVersion: parseVersion(leftVersion),
    tookVersion: parseVersion(tookVersion),
  };
};

// json leads http, and yaml stands behind them.
const plan: BisectPlan = {
  changes: [
    {
      lastStep: 3,
      needs: [],
      packages: [buildMovedPackage('json', '1.0.0', '2.0.0'), buildMovedPackage('http', '1.0.0', '3.0.0')],
      leadVersions: ['1.0.0', '1.2.0', '1.4.0', '2.0.0'].map(parseVersion),
    },
    {
      lastStep: 1,
      needs: [],
      packages: [buildMovedPackage('yaml', '2.0.0', '1.0.0')],
      leadVersions: ['2.0.0', '1.0.0'].map(parseVersion),
    },
  ],
  laterStarts: [],
  leftOut: [
    { name: parseName('json'), version: parseVersion('1.1.0'), reason: { kind: 'yanked' } },
    { name: parseName('json'), version: parseVersion('1.3.0'), reason: { kind: 'unpublished' } },
    { name: parseName('http'), version: parseVersion('2.0.0'), reason: { kind: 'yanked' } },
    { name: parseName('yaml'), version: parseVersion('1.5.0'), reason: { kind: 'yanked' } },
  ],
};

const planWithLaterStart: BisectPlan = {
  ...plan,
  laterStarts: [{
    name: parseName('json'),
    earlierVersion: parseVersion('0.9.0'),
    startVersion: parseVersion('1.0.0'),
    refusal: null,
  }],
};

const refusedCrate = buildSpecCrateAnswer('app', buildSpecGoalsAnswer([specOpenGoal]));
const acceptedCrate = buildSpecCrateAnswer('geometry', specAcceptedAnswer);

const buildAcceptedState = (state: number[], versions: Record<string, string>): RecordedState =>
{
  return { state: state, record: buildProvedRecord(buildVersions(versions), [acceptedCrate]) };
};

const buildRefusedState = (state: number[], versions: Record<string, string>): RecordedState =>
{
  return { state: state, record: buildProvedRecord(buildVersions(versions), [acceptedCrate, refusedCrate]) };
};

describe('buildProvedRecord', () =>
{
  it.each<{ title: string; answers: CheckAnswer[]; answer: string; unprovedCount: number; }>([
    { title: 'accepted packages', answers: [specAcceptedAnswer], answer: 'accepted', unprovedCount: 0 },
    {
      title: 'a refused package behind an undecided one',
      answers: [specAcceptedAnswer, notReachedAnswer, specDependencyRefusedAnswer],
      answer: 'refused',
      unprovedCount: 2,
    },
    {
      title: 'an undecided package',
      answers: [specAcceptedAnswer, timedOutAnswer],
      answer: 'undecided',
      unprovedCount: 1,
    },
    { title: 'an uncheckable package', answers: [uncheckableAnswer], answer: 'uncheckable', unprovedCount: 1 },
  ])('answers $answer for $title', ({ answers, answer, unprovedCount }) =>
  {
    const versions = buildVersions({ json: '1.0.0' });
    const record = buildProvedRecord(versions, answers.map((crateAnswer) => buildSpecCrateAnswer('app', crateAnswer)));

    expect(record).toMatchObject({ kind: 'proved', versions: versions, answer: answer });
    expect(record.unproved).toHaveLength(unprovedCount);
  });
});

describe('recordToAnswer', () =>
{
  it.each<{ title: string; record: BisectStateRecord; answer: string; }>([
    { title: 'an accepted proof', record: buildProvedRecord([], [acceptedCrate]), answer: 'accepted' },
    { title: 'a refused proof', record: buildProvedRecord([], [refusedCrate]), answer: 'refused' },
    {
      title: 'an undecided proof',
      record: buildProvedRecord([], [buildSpecCrateAnswer('app', timedOutAnswer)]),
      answer: 'none',
    },
    {
      title: 'an uncheckable package',
      record: buildProvedRecord([], [buildSpecCrateAnswer('app', uncheckableAnswer)]),
      answer: 'none',
    },
    {
      title: 'a state without a proof',
      record: { kind: 'not-proved', versions: [], reason: 'No versions fit together.' },
      answer: 'none',
    },
  ])('answers $answer for $title', ({ record, answer }) =>
  {
    expect(recordToAnswer(record)).toBe(answer);
  });
});

describe('listFoundCulprits', () =>
{
  it('gives the change its two versions, the goals of the first refused state, and the versions between', () =>
  {
    const found: BisectEndFound['found'] = [{ index: 0, goodState: [0, 0], badState: [3, 0] }];
    const culprits = listFoundCulprits({
      plan: plan,
      found: found,
      recorded: [
        buildRefusedState([3, 0], { json: '2.0.0', http: '3.0.0', yaml: '2.0.0' }),
        buildAcceptedState([0, 0], { json: '1.0.0', http: '1.0.0', yaml: '2.0.0' }),
        {
          state: [1, 0],
          record: { kind: 'not-proved', versions: [], reason: 'No versions fit together with json 1.2.0.' },
        },
        {
          state: [2, 0],
          record: buildProvedRecord([], [
            buildSpecCrateAnswer('app', notReachedAnswer),
            buildSpecCrateAnswer('geometry', timedOutAnswer),
          ]),
        },
      ],
    });

    expect(culprits).toEqual([{
      packages: [
        { name: 'json', lastGoodVersion: '1.0.0', firstBadVersion: '2.0.0' },
        { name: 'http', lastGoodVersion: '1.0.0', firstBadVersion: '3.0.0' },
      ],
      unproved: [refusedCrate],
      leftOut: [
        { name: 'json', version: '1.1.0', reason: { kind: 'yanked' } },
        {
          name: 'json',
          version: '1.2.0',
          reason: { kind: 'unanswered', text: 'No versions fit together with json 1.2.0.' },
        },
        { name: 'json', version: '1.3.0', reason: { kind: 'unpublished' } },
        {
          name: 'json',
          version: '1.4.0',
          reason: {
            kind: 'unanswered',
            text: 'geometry 1.0.0 is undecided, since the timeout of 60 seconds stopped the proof.',
          },
        },
        { name: 'http', version: '2.0.0', reason: { kind: 'yanked' } },
      ],
    }]);
  });

  it('leaves out a package whose version stays, and each version outside the two', () =>
  {
    const [culprit] = listFoundCulprits({
      plan: plan,
      found: [{ index: 0, goodState: [1, 0], badState: [2, 0] }],
      recorded: [
        buildAcceptedState([1, 0], { json: '1.2.0', http: '1.0.0', yaml: '2.0.0' }),
        buildRefusedState([2, 0], { json: '1.4.0', http: '1.0.0', yaml: '2.0.0' }),
      ],
    });

    expect(culprit).toMatchObject({
      packages: [{ name: 'json', lastGoodVersion: '1.2.0', firstBadVersion: '1.4.0' }],
      leftOut: [{ version: '1.3.0' }],
    });
    expect(culprit.packages).toHaveLength(1);
  });

  it('keeps the order of the search, and reads a downgrade', () =>
  {
    const culprits = listFoundCulprits({
      plan: plan,
      found: [
        { index: 1, goodState: [3, 0], badState: [3, 1] },
        { index: 0, goodState: [2, 1], badState: [3, 1] },
      ],
      recorded: [
        buildAcceptedState([3, 0], { json: '2.0.0', http: '3.0.0', yaml: '2.0.0' }),
        buildAcceptedState([2, 1], { json: '1.4.0', http: '3.0.0', yaml: '1.0.0' }),
        buildRefusedState([3, 1], { json: '2.0.0', http: '3.0.0', yaml: '1.0.0' }),
      ],
    });

    expect(culprits).toMatchObject([
      {
        packages: [{ name: 'yaml', lastGoodVersion: '2.0.0', firstBadVersion: '1.0.0' }],
        leftOut: [{ name: 'yaml', version: '1.5.0' }],
      },
      { packages: [{ name: 'json', lastGoodVersion: '1.4.0', firstBadVersion: '2.0.0' }], leftOut: [] },
    ]);
  });
});

describe('listChangeNames', () =>
{
  it('names every package of the changes', () =>
  {
    expect(listChangeNames(plan, [0, 1])).toEqual(['json', 'http', 'yaml']);
    expect(listChangeNames(plan, [])).toEqual([]);
  });
});

describe('bisectEndToOutcome', () =>
{
  it.each<{ end: Exclude<BisectEnd, BisectEndFound>; outcome: object; laterOutcome: object; }>([
    {
      end: { kind: 'current-accepted' },
      outcome: { kind: 'nothing-broken' },
      laterOutcome: { kind: 'nothing-broken' },
    },
    {
      end: { kind: 'current-unanswered' },
      outcome: { kind: 'current-unanswered' },
      laterOutcome: { kind: 'current-unanswered' },
    },
    { end: { kind: 'base-refused' }, outcome: { kind: 'project' }, laterOutcome: { kind: 'earlier-unreachable' } },
    {
      end: { kind: 'base-unanswered' },
      outcome: { kind: 'earlier-unanswered' },
      laterOutcome: { kind: 'earlier-unanswered' },
    },
    {
      end: { kind: 'changes-unanswered', indexes: [1] },
      outcome: { kind: 'packages-unanswered', names: ['yaml'] },
      laterOutcome: { kind: 'packages-unanswered', names: ['yaml'] },
    },
  ])('reads $end.kind without and with a later start', ({ end, outcome, laterOutcome }) =>
  {
    expect(bisectEndToOutcome(plan, end)).toEqual(outcome);
    expect(bisectEndToOutcome(planWithLaterStart, end)).toEqual(laterOutcome);
  });
});

describe('getBisectExitStatus', () =>
{
  const culprit = {
    packages: [{
      name: parseName('json'),
      lastGoodVersion: parseVersion('1.0.0'),
      firstBadVersion: parseVersion('2.0.0'),
      comparison: { kind: 'not-compared' as const, reason: 'The registry did not answer.' },
    }] satisfies [object],
    unproved: [],
    leftOut: [],
  };

  it.each<{ outcome: BisectOutcome; status: number; }>([
    { outcome: { kind: 'nothing-broken' }, status: 0 },
    {
      outcome: {
        kind: 'found',
        culprits: [culprit],
        openPartners: [],
        restore: { kind: 'unsettled', reason: 'The registry did not answer.' },
      },
      status: 2,
    },
    { outcome: { kind: 'current-unanswered' }, status: 3 },
    { outcome: { kind: 'earlier-unanswered' }, status: 3 },
    { outcome: { kind: 'earlier-unreachable' }, status: 3 },
    { outcome: { kind: 'packages-unanswered', names: [] }, status: 3 },
    { outcome: { kind: 'project' }, status: 4 },
    { outcome: { kind: 'interrupted' }, status: 130 },
  ])('answers $status for $outcome.kind', ({ outcome, status }) =>
  {
    const result = {
      compiler: specCompiler,
      earlier: { kind: 'commit' as const, commit: 'a'.repeat(40) },
      laterStarts: [],
      states: [],
      outcome: outcome,
    };

    expect(getBisectExitStatus(result)).toBe(status);
  });
});
