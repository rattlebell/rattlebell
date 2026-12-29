import { describe, expect, it } from 'vitest';

import type { CheckAnswer } from '@rattlebell/contract/checks';

import type { SpecBisect } from './bisect.fixtures.ts';
import type { BisectedVersion } from './changes.ts';
import type { BisectStateRecord, FoundCulprit, RecordedState } from './found-culprits.ts';
import type { BisectEndFound } from './search.ts';

import { getSpecValue } from '../../testing/bell-result.ts';
import { toSpecName, toSpecVersion } from '../../testing/dependency-commands.ts';
import {
  buildSpecCrateAnswer,
  buildSpecGoalsAnswer,
  specAcceptedAnswer,
  specDependencyRefusedAnswer,
  specOpenGoal,
} from '../../testing/proof-system.ts';
import { buildSpecBisectInputs, specBisectPlan } from './bisect.fixtures.ts';
import { listStateVersions, loadStateGraph, planBisect } from './changes.ts';
import { buildProvedRecord, listFoundCulprits, listRestoredChanges, recordToAnswer } from './found-culprits.ts';
import { findNextMove } from './search.ts';

const timedOutAnswer: CheckAnswer = { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 60 } };
const notReachedAnswer: CheckAnswer = { state: 'undecided', cause: { kind: 'not-reached' } };
const uncheckableAnswer: CheckAnswer = {
  state: 'uncheckable',
  cause: { kind: 'setting-unsupported', settings: ['axiom'] },
};
const refusedAnswer = buildSpecGoalsAnswer([specOpenGoal]);

const refusedCrate = buildSpecCrateAnswer('app', refusedAnswer);
const acceptedCrate = buildSpecCrateAnswer('geometry', specAcceptedAnswer);

const buildVersions = (versions: Record<string, string>): BisectedVersion[] =>
{
  return Object.entries(versions).map(([name, version]) =>
  {
    return { name: toSpecName(name), version: toSpecVersion(version) };
  });
};

const buildAcceptedState = (state: number[]): RecordedState =>
{
  return { state: state, record: buildProvedRecord([], [acceptedCrate]) };
};

const buildRefusedState = (state: number[]): RecordedState =>
{
  return { state: state, record: buildProvedRecord([], [acceptedCrate, refusedCrate]) };
};

// The whole bisect without a proof system: the project gets its answer from the versions of each state.
const searchSpecCulprits = async (
  fixture: SpecBisect,
  answerProject: (versions: Record<string, string>) => CheckAnswer,
): Promise<[FoundCulprit, ...FoundCulprit[]]> =>
{
  const inputs = buildSpecBisectInputs(fixture);
  const plan = getSpecValue(await planBisect(inputs));
  const recorded: RecordedState[] = [];

  for (;;)
  {
    const answered = recorded.map(({ state, record }) => ({ state: state, answer: recordToAnswer(record) }));
    const move = findNextMove(plan.changes, answered);

    if (move.kind === 'found')
    {
      return listFoundCulprits({ plan: plan, found: move.found, recorded: recorded });
    }

    if (move.kind !== 'prove')
    {
      throw new Error(`Expected a culprit, and the search ended with ${move.kind}.`);
    }

    const search = getSpecValue(await loadStateGraph({ inputs: inputs, plan: plan, state: move.state }));

    if (search.kind !== 'found')
    {
      throw new Error(`Expected a graph for the state ${move.state.join(', ')}.`);
    }

    const versions = listStateVersions({ plan: plan, state: move.state, lockfile: search.lockfile });
    const answer = answerProject(Object.fromEntries(versions.map(({ name, version }) => [name, version])));

    recorded.push({ state: move.state, record: buildProvedRecord(versions, [buildSpecCrateAnswer('app', answer)]) });
  }
};

// Each http takes the json of its own major version alone.
const httpWithJson: SpecBisect = {
  project: { dependencies: { http: '*', json: '*' } },
  packages: {
    http: [
      { version: '1.0.0', dependencies: { json: '^1.0.0' } },
      { version: '1.5.0', dependencies: { json: '^1.0.0' } },
      { version: '2.0.0', dependencies: { json: '^2.0.0' } },
    ],
    json: [{ version: '1.0.0' }, { version: '1.1.0' }, { version: '1.2.0' }, { version: '2.0.0' }],
  },
  earlier: { http: '1.0.0', json: '1.0.0' },
  current: { http: '2.0.0', json: '2.0.0' },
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
    const culprits = await searchSpecCulprits(httpWithJson, (versions) =>
    {
      return versions['http'] === '1.0.0' ? specAcceptedAnswer : refusedAnswer;
    });

    expect(culprits).toMatchObject([{
      packages: [{ name: 'http', lastGoodVersion: '1.0.0', firstBadVersion: '1.5.0' }],
      leftOut: [],
    }]);
  });

  it('names both packages of a pair, and lists a version of either that a step without an answer held once', async () =>
  {
    const culprits = await searchSpecCulprits(httpWithJson, (versions) =>
    {
      if (versions['http'] === '1.5.0')
      {
        return timedOutAnswer;
      }

      return versions['http'] === '1.0.0' ? specAcceptedAnswer : refusedAnswer;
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
    const changes = listRestoredChanges(specBisectPlan, [
      { index: 1, goodState: [2, 0], badState: [2, 1] },
      { index: 0, goodState: [1, 1], badState: [2, 1] },
    ]);

    expect(changes).toEqual([
      { culprits: buildVersions({ yaml: '2.0.0' }), packages: buildVersions({ yaml: '2.0.0' }) },
      { culprits: buildVersions({ json: '1.2.0' }), packages: buildVersions({ http: '1.0.0', json: '1.2.0' }) },
    ]);
  });
});
