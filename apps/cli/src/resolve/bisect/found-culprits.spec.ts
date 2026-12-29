import { describe, expect, it } from 'vitest';

import type { CheckAnswer } from '@rattlebell/contract/checks';

import type { BisectStateRecord, RecordedState } from './found-culprits.ts';
import type { BisectEndFound } from './search.ts';

import { buildTimedOutAnswer, notReachedAnswer } from '@rattlebell/contract/reported-text';

import {
  buildSpecCrateAnswer,
  specAcceptedAnswer,
  specDependencyRefusedAnswer,
  specRefusedAnswer,
} from '../../testing/proof-system.ts';
import {
  buildSpecApiBringingJson,
  listSpecBisectedVersions,
  refuseSpecNewestJson,
  searchSpecBisect,
  specBisectPlan,
  specHttpBeforeJson,
  specJsonComingBack,
} from './bisect.fixtures.ts';
import { listStateVersions } from './changes.ts';
import { buildProvedRecord, listFoundCulprits, listRestoredChanges, recordToAnswer } from './found-culprits.ts';

const timedOutAnswer = buildTimedOutAnswer(60);
const uncheckableAnswer: CheckAnswer = {
  state: 'uncheckable',
  cause: { kind: 'setting-unsupported', settings: ['axiom'] },
};

const refusedCrate = buildSpecCrateAnswer('app', specRefusedAnswer);
const acceptedCrate = buildSpecCrateAnswer('geometry', specAcceptedAnswer);

// Of specBisectPlan, whose every graph holds all of its packages.
const listPlannedVersions = (state: number[]): RecordedState['record']['versions'] =>
{
  return listStateVersions({ plan: specBisectPlan, state: state, lockfile: null });
};

const buildAcceptedState = (state: number[]): RecordedState =>
{
  return { state: state, record: buildProvedRecord(listPlannedVersions(state), [acceptedCrate]) };
};

const buildRefusedState = (state: number[]): RecordedState =>
{
  return { state: state, record: buildProvedRecord(listPlannedVersions(state), [acceptedCrate, refusedCrate]) };
};

const searchSpecCulprits = async (
  ...params: Parameters<typeof searchSpecBisect>
): Promise<ReturnType<typeof listFoundCulprits>> =>
{
  return listFoundCulprits((await searchSpecBisect(...params)).search);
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
    const versions = listSpecBisectedVersions({ json: '1.0.0' });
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
      plan: specBisectPlan,
      found: found,
      recorded: [
        buildRefusedState([3, 0]),
        buildAcceptedState([0, 0]),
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
        { name: 'http', lastGoodVersion: '1.0.0', firstBadVersion: '3.0.0' },
        { name: 'json', lastGoodVersion: '1.0.0', firstBadVersion: '2.0.0' },
      ],
      broughtAlong: [],
      unproved: [refusedCrate],
      leftOut: [
        { name: 'http', version: '2.0.0', reason: { kind: 'passed-over' } },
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
      ],
    }]);
  });

  it('leaves out a package whose version stays, and each version outside the two', () =>
  {
    const [culprit] = listFoundCulprits({
      plan: specBisectPlan,
      found: [{ index: 0, goodState: [1, 0], badState: [2, 0] }],
      recorded: [buildAcceptedState([1, 0]), buildRefusedState([2, 0])],
    });

    expect(culprit).toMatchObject({
      packages: [{ name: 'json', lastGoodVersion: '1.2.0', firstBadVersion: '1.4.0' }],
      leftOut: [{ version: '1.3.0' }],
    });
  });

  it('keeps the order of the search, and reads a downgrade', () =>
  {
    const culprits = listFoundCulprits({
      plan: specBisectPlan,
      found: [
        { index: 1, goodState: [2, 0], badState: [2, 1] },
        { index: 0, goodState: [1, 1], badState: [2, 1] },
      ],
      recorded: [buildAcceptedState([2, 0]), buildAcceptedState([1, 1]), buildRefusedState([2, 1])],
    });

    expect(culprits).toMatchObject([
      {
        packages: [{ name: 'yaml', lastGoodVersion: '2.0.0', firstBadVersion: '1.0.0' }],
        leftOut: [{ name: 'yaml', version: '1.5.0' }],
      },
      {
        packages: [{ name: 'json', lastGoodVersion: '1.2.0', firstBadVersion: '1.4.0' }],
        leftOut: [{ version: '1.3.0' }],
      },
    ]);
  });

  it('names the one package at fault among those that only fit together', async () =>
  {
    const culprits = await searchSpecCulprits(specHttpBeforeJson, (versions) =>
    {
      return versions['http'] === '1.0.0' ? specAcceptedAnswer : specRefusedAnswer;
    });

    expect(culprits).toMatchObject([{
      packages: [{ name: 'http', lastGoodVersion: '1.0.0', firstBadVersion: '1.5.0' }],
      leftOut: [],
    }]);
  });

  it('names a moved package beside the one that brings it back into the graph', async () =>
  {
    const culprits = await searchSpecCulprits(specJsonComingBack, refuseSpecNewestJson);

    expect(culprits).toMatchObject([{
      packages: [
        { name: 'web', lastGoodVersion: '1.0.0', firstBadVersion: '2.0.0' },
        { name: 'json', lastGoodVersion: '1.0.0', firstBadVersion: '2.0.0' },
      ],
      broughtAlong: [],
      leftOut: [],
    }]);
  });

  it('leaves out each version between of a package that came back, and says why', async () =>
  {
    const culprits = await searchSpecCulprits({
      ...specJsonComingBack,
      packages: {
        ...specJsonComingBack.packages,
        json: [
          { version: '1.0.0' },
          { version: '1.1.0' },
          { version: '1.2.0', yank: { message: 'Broken.', yankedAt: '2026-05-20T00:00:00.000Z' } },
          { version: '2.0.0' },
        ],
      },
    }, refuseSpecNewestJson);

    expect(culprits).toMatchObject([{
      packages: [{ name: 'web' }, { name: 'json', lastGoodVersion: '1.0.0', firstBadVersion: '2.0.0' }],
      leftOut: [
        { name: 'json', version: '1.1.0', reason: { kind: 'not-held' } },
        { name: 'json', version: '1.2.0', reason: { kind: 'yanked' } },
      ],
    }]);
  });

  it('names a package that comes back in the step of several that only fit together', async () =>
  {
    const culprits = await searchSpecCulprits({
      ...specJsonComingBack,
      packages: {
        ...specJsonComingBack.packages,
        web: [
          { version: '1.0.0', dependencies: { zip: '^1.0.0' } },
          { version: '2.0.0', dependencies: { json: '^2.0.0', zip: '^2.0.0' } },
        ],
        zip: [
          { version: '1.0.0', dependencies: { web: '^1.0.0' } },
          { version: '2.0.0', dependencies: { web: '^2.0.0' } },
        ],
      },
    }, refuseSpecNewestJson);

    expect(culprits).toMatchObject([{ packages: [{ name: 'web' }, { name: 'zip' }, { name: 'json' }] }]);
  });

  it('names a package that came back with one of two changes that fail only together', async () =>
  {
    const culprits = await searchSpecCulprits({
      ...specJsonComingBack,
      project: { dependencies: { ...specJsonComingBack.project.dependencies, kit: '*' } },
      packages: { ...specJsonComingBack.packages, kit: [{ version: '1.0.0' }, { version: '2.0.0' }] },
      earlier: { ...specJsonComingBack.earlier, kit: '1.0.0' },
      current: { ...specJsonComingBack.current, kit: '2.0.0' },
    }, (versions) =>
    {
      return versions['json'] === '2.0.0' && versions['kit'] === '2.0.0' ? specRefusedAnswer : specAcceptedAnswer;
    });

    expect(culprits).toMatchObject([
      { packages: [{ name: 'web' }, { name: 'json', lastGoodVersion: '1.0.0' }] },
      { packages: [{ name: 'kit' }] },
    ]);
  });

  it('names a package once where it is a change of its own beside the one that brings it', async () =>
  {
    const culprits = await searchSpecCulprits(buildSpecApiBringingJson('*'), refuseSpecNewestJson);

    expect(culprits).toMatchObject([
      { packages: [{ name: 'json', lastGoodVersion: '1.0.0', firstBadVersion: '2.0.0' }], broughtAlong: [] },
      { packages: [{ name: 'api', lastGoodVersion: '1.0.0', firstBadVersion: '2.0.0' }], broughtAlong: [] },
    ]);
    expect(culprits.map(({ packages }) => packages.length)).toEqual([1, 1]);
  });

  it('does not name a package that came back at a version a proof accepted without the change', async () =>
  {
    const culprits = await searchSpecCulprits({
      project: { dependencies: { bytes: '*', kit: '*', web: '*' } },
      packages: {
        bytes: [{ version: '1.0.0' }, { version: '2.0.0' }],
        json: [{ version: '1.0.0' }, { version: '2.0.0' }],
        kit: [{ version: '1.0.0', dependencies: { json: '*' } }, { version: '2.0.0' }],
        web: [{ version: '1.0.0' }, { version: '2.0.0', dependencies: { json: '^2.0.0' } }],
      },
      earlier: { bytes: '1.0.0', json: '1.0.0', kit: '1.0.0', web: '1.0.0' },
      current: { bytes: '2.0.0', json: '2.0.0', kit: '2.0.0', web: '2.0.0' },
    }, (versions) => versions['web'] === '2.0.0' ? specRefusedAnswer : specAcceptedAnswer);

    expect(culprits.map(({ packages }) => packages.map(({ name }) => name))).toEqual([['web']]);
    expect(culprits).toMatchObject([{ broughtAlong: [] }]);
  });

  it.each([
    { title: 'its current version', range: '^2.0.0', version: '2.0.0' },
    { title: 'its earlier version', range: '*', version: '1.0.0' },
  ])('claims no good version of a package that no accepted graph held, at $title', async ({ range, version }) =>
  {
    const culprits = await searchSpecCulprits(buildSpecApiBringingJson(range), (versions) =>
    {
      return versions['api'] === '2.0.0' ? specRefusedAnswer : specAcceptedAnswer;
    });

    expect(culprits).toMatchObject([{ broughtAlong: [{ name: 'json', version: version }] }]);
    expect(culprits[0].packages.map(({ name }) => name)).toEqual(['api']);
  });

  it('names both packages of a pair, and lists a version of either that a step without an answer held once', async () =>
  {
    const culprits = await searchSpecCulprits(specHttpBeforeJson, (versions) =>
    {
      if (versions['http'] === '1.5.0')
      {
        return timedOutAnswer;
      }

      return versions['http'] === '1.0.0' ? specAcceptedAnswer : specRefusedAnswer;
    });

    expect(culprits).toMatchObject([{
      packages: [
        { name: 'http', lastGoodVersion: '1.0.0', firstBadVersion: '2.0.0' },
        { name: 'json', lastGoodVersion: '1.0.0', firstBadVersion: '2.0.0' },
      ],
      leftOut: [
        { name: 'http', version: '1.5.0', reason: { kind: 'unanswered' } },
        { name: 'json', version: '1.1.0', reason: { kind: 'unanswered' } },
        { name: 'json', version: '1.2.0', reason: { kind: 'unanswered' } },
      ],
    }]);
  });
});

describe('listRestoredChanges', () =>
{
  it('gives each change the packages of its culprit, and all that stand elsewhere today', () =>
  {
    const changes = listRestoredChanges({
      plan: specBisectPlan,
      found: [
        { index: 1, goodState: [2, 0], badState: [2, 1] },
        { index: 0, goodState: [1, 1], badState: [2, 1] },
      ],
      recorded: [buildAcceptedState([2, 0]), buildAcceptedState([1, 1]), buildRefusedState([2, 1])],
    });

    expect(changes).toEqual([
      {
        culprits: listSpecBisectedVersions({ yaml: '2.0.0' }),
        packages: listSpecBisectedVersions({ yaml: '2.0.0' }),
        broughtAlong: [],
      },
      {
        culprits: listSpecBisectedVersions({ json: '1.2.0' }),
        packages: listSpecBisectedVersions({ http: '1.0.0', json: '1.2.0' }),
        broughtAlong: [],
      },
    ]);
  });

  it('sends a package that came back to the last version a proof accepted', async () =>
  {
    const { search } = await searchSpecBisect(specJsonComingBack, refuseSpecNewestJson);
    const goodVersions = listSpecBisectedVersions({ web: '1.0.0', json: '1.0.0' });

    expect(listRestoredChanges(search)).toEqual([
      { culprits: goodVersions, packages: goodVersions, broughtAlong: [] },
    ]);
  });

  it('holds each way back to a package that came with it, also where another culprit names the package', async () =>
  {
    const { search } = await searchSpecBisect(buildSpecApiBringingJson('*'), refuseSpecNewestJson);

    const json = listSpecBisectedVersions({ json: '1.0.0' });
    const api = listSpecBisectedVersions({ api: '1.0.0' });

    expect(listRestoredChanges(search)).toEqual([
      { culprits: json, packages: json, broughtAlong: [] },
      { culprits: api, packages: api, broughtAlong: listSpecBisectedVersions({ json: '2.0.0' }) },
    ]);
  });
});
