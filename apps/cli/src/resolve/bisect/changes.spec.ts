import { describe, expect, it } from 'vitest';

import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';

import type { SpecAgedVersion } from '../../testing/package-documents.ts';
import type { SpecBisect } from './bisect.fixtures.ts';
import type { BisectInputs, BisectPlan, StateGraphSearch } from './changes.ts';

import { lockfileFormat2Schema } from '@rattlebell/contract/lockfile';
import {
  buildContradictingDependencies,
  buildContradictingRootRanges,
} from '@rattlebell/resolver/contradicting-packages.fixtures';

import { getSpecError, getSpecValue } from '../../testing/bell-result.ts';
import { buildSpecIntegrity } from '../../testing/package-documents.ts';
import { bisectEndToOutcome } from './bisect-result.ts';
import { buildSpecBisectInputs, getSpecLockedVersions, specDocumentError } from './bisect.fixtures.ts';
import { listStateVersions, loadStateGraph, planBisect } from './changes.ts';

const listVersions = (...versions: string[]): SpecAgedVersion[] =>
{
  return versions.map((version) => ({ version: version }));
};

const loadPlan = async (fixture: SpecBisect): Promise<{ inputs: BisectInputs; plan: BisectPlan; }> =>
{
  const inputs = buildSpecBisectInputs(fixture);

  return { inputs: inputs, plan: getSpecValue(await planBisect(inputs)) };
};

const loadGraph = async (fixture: SpecBisect, state: number[]): Promise<StateGraphSearch> =>
{
  return getSpecValue(await loadStateGraph({ ...await loadPlan(fixture), state: state }));
};

const getLockfile = (search: StateGraphSearch): LockfileFormat2 =>
{
  if (search.kind !== 'found')
  {
    throw new Error(`Expected a graph, and the search ended with ${search.kind}.`);
  }

  return search.lockfile;
};

const loadStateVersions = async (fixture: SpecBisect, state: number[]): Promise<Record<string, string>> =>
{
  return getSpecLockedVersions(getLockfile(await loadGraph(fixture, state)));
};

// Of each change, the versions at each of its steps.
const listSteps = (plan: BisectPlan): Record<string, string>[][] =>
{
  return plan.changes.map((change) => change.steps.map((versions) => Object.fromEntries(versions)));
};

// Each change as the versions of its packages, with the names of the packages it needs.
const listChanges = (plan: BisectPlan): { versions: string[]; needs: string[]; }[] =>
{
  return plan.changes.map((change) =>
  {
    return {
      versions: change.packages.map(({ name, leftVersion, tookVersion }) => `${name} ${leftVersion} ${tookVersion}`),
      needs: change.needs.map((index) => plan.changes[index]?.packages[0].name ?? 'none'),
    };
  });
};

const jsonAndYaml: SpecBisect = {
  project: { dependencies: { json: '*', yaml: '*' } },
  packages: { json: listVersions('1.0.0', '1.1.0', '1.2.0', '2.0.0'), yaml: listVersions('1.0.0', '1.1.0') },
  earlier: { json: '1.0.0', yaml: '1.0.0' },
  current: { json: '2.0.0', yaml: '1.1.0' },
};

// http 2.0.0 takes the newer json, and http 1.0.0 takes either.
const httpNeedingJson: SpecBisect = {
  project: { dependencies: { http: '*', json: '*' } },
  packages: {
    http: [
      { version: '1.0.0', dependencies: { json: '*' } },
      { version: '2.0.0', dependencies: { json: '^2.0.0' } },
    ],
    json: listVersions('1.0.0', '2.0.0'),
  },
  earlier: { http: '1.0.0', json: '1.0.0' },
  current: { http: '2.0.0', json: '2.0.0' },
};

// Each http takes the json of its own major version alone.
const httpWithJson: SpecBisect = {
  ...httpNeedingJson,
  packages: {
    http: [
      { version: '1.0.0', dependencies: { json: '^1.0.0' } },
      { version: '2.0.0', dependencies: { json: '^2.0.0' } },
    ],
    json: listVersions('1.0.0', '1.1.0', '1.2.0', '2.0.0'),
  },
};

// http moves by a version of its own before the two have to move together.
const httpBeforeJson: SpecBisect = {
  ...httpWithJson,
  packages: {
    ...httpWithJson.packages,
    http: [
      { version: '1.0.0', dependencies: { json: '^1.0.0' } },
      { version: '1.5.0', dependencies: { json: '^1.0.0' } },
      { version: '2.0.0', dependencies: { json: '^2.0.0' } },
    ],
  },
};

const contradictingPackages: SpecBisect['packages'] = Object.fromEntries(
  Object.entries(buildContradictingDependencies(13)).map(([name, versions]) =>
  {
    return [
      name,
      Object.entries(versions).map(([version, dependencies]) => ({ version: version, dependencies: dependencies })),
    ];
  }),
);

describe('planBisect', () =>
{
  it('takes each moved package as a change with the versions published between its ends', async () =>
  {
    const { plan } = await loadPlan(jsonAndYaml);

    expect(plan).toMatchObject({
      changes: [
        { lastStep: 3, needs: [], packages: [{ name: 'json' }] },
        { lastStep: 1, needs: [], packages: [{ name: 'yaml' }] },
      ],
      replacedStarts: [],
      leftOut: [],
    });
    expect(listSteps(plan)).toEqual([
      [{ json: '1.0.0' }, { json: '1.1.0' }, { json: '1.2.0' }, { json: '2.0.0' }],
      [{ yaml: '1.0.0' }, { yaml: '1.1.0' }],
    ]);
  });

  it('counts no added, removed, unchanged, or path package as a change', async () =>
  {
    const { plan } = await loadPlan({
      project: { dependencies: { http: '*', helper: { path: '../helper' } } },
      packages: {
        http: [
          { version: '1.0.0', dependencies: { text: '*' } },
          { version: '2.0.0', dependencies: { zlib: '*' } },
        ],
        json: listVersions('1.0.0', '1.1.0'),
        text: listVersions('1.0.0'),
        zlib: listVersions('1.0.0'),
      },
      earlier: { http: '1.0.0', json: '1.0.0', text: '1.0.0' },
      current: { http: '2.0.0', json: '1.0.0', zlib: '1.0.0' },
      locals: { helper: { json: '*' } },
    });

    expect(listChanges(plan)).toEqual([{ versions: ['http 1.0.0 2.0.0'], needs: [] }]);
  });

  it('plans nothing where nothing moved', async () =>
  {
    const { plan } = await loadPlan({ ...jsonAndYaml, earlier: jsonAndYaml.current });

    expect(plan).toEqual({ changes: [], replacedStarts: [], leftOut: [] });
  });

  it('leaves out each version between that no state can hold, and says why', async () =>
  {
    const { plan } = await loadPlan({
      ...jsonAndYaml,
      packages: {
        ...jsonAndYaml.packages,
        json: [
          { version: '1.0.0' },
          { version: '1.1.0', yank: { message: 'Broken.', yankedAt: '2026-05-20T00:00:00.000Z' } },
          { version: '1.2.0', platform: 'refused' },
          { version: '1.3.0', state: 'unpublished' },
          { version: '1.4.0', hoursAgo: 1 },
          { version: '1.5.0' },
          { version: '2.0.0' },
        ],
      },
    });

    expect(listSteps(plan)[0]).toEqual([{ json: '1.0.0' }, { json: '1.5.0' }, { json: '2.0.0' }]);
    expect(plan.leftOut).toMatchObject([
      { name: 'json', version: '1.1.0', reason: { kind: 'yanked' } },
      { name: 'json', version: '1.2.0', reason: { kind: 'not-accepted', state: 'refused' } },
      { name: 'json', version: '1.3.0', reason: { kind: 'unpublished' } },
      { name: 'json', version: '1.4.0', reason: { kind: 'too-young' } },
    ]);
  });

  it.each<{ title: string; fields: Partial<SpecAgedVersion>; refusal: object; }>([
    { title: 'unpublished', fields: { state: 'unpublished' }, refusal: { kind: 'unpublished' } },
    { title: 'refused', fields: { platform: 'refused' }, refusal: { kind: 'not-accepted', state: 'refused' } },
    { title: 'too young', fields: { hoursAgo: 1 }, refusal: { kind: 'too-young' } },
  ])('starts later where the earlier version is $title, up to the current one', async ({ fields, refusal }) =>
  {
    const buildFixture = (...laterVersions: string[]): SpecBisect =>
    {
      return {
        project: { dependencies: { json: '*' } },
        packages: { json: [{ version: '1.0.0', ...fields }, ...listVersions(...laterVersions)] },
        earlier: { json: '1.0.0' },
        current: { json: '2.0.0' },
      };
    };
    const later = await loadPlan(buildFixture('1.1.0', '2.0.0'));
    const none = await loadPlan(buildFixture('2.0.0'));

    expect(listChanges(later.plan)).toEqual([{ versions: ['json 1.1.0 2.0.0'], needs: [] }]);
    expect(later.plan.replacedStarts).toMatchObject([
      { name: 'json', earlierVersion: '1.0.0', startVersion: '1.1.0', refusal: refusal },
    ]);
    expect(none.plan.changes).toEqual([]);
    expect(none.plan.replacedStarts).toMatchObject([{ name: 'json', startVersion: '2.0.0', refusal: refusal }]);
  });

  it('starts at a yanked earlier version, since the lock lifts its yank, also where the current one is yanked', async () =>
  {
    const yank = { message: 'Broken.', yankedAt: '2026-05-20T00:00:00.000Z' };
    const fixture: SpecBisect = {
      ...httpNeedingJson,
      packages: {
        ...httpNeedingJson.packages,
        json: [{ version: '1.0.0', yank: yank }, { version: '2.0.0', yank: yank }],
      },
    };
    const { plan } = await loadPlan(fixture);

    expect(plan.replacedStarts).toEqual([]);
    expect(listChanges(plan)).toEqual([
      { versions: ['json 1.0.0 2.0.0'], needs: [] },
      { versions: ['http 1.0.0 2.0.0'], needs: ['json'] },
    ]);
    expect(await loadStateVersions(fixture, [0, 0])).toEqual({ http: '1.0.0', json: '1.0.0' });
    expect(await loadStateVersions(fixture, [1, 0])).toEqual({ http: '1.0.0', json: '2.0.0' });
  });

  it('starts later without a refusal where a range of the project keeps the earlier version out', async () =>
  {
    const { plan } = await loadPlan({ ...jsonAndYaml, project: { dependencies: { json: '>=1.2.0', yaml: '*' } } });

    expect(plan.replacedStarts).toEqual([
      { name: 'json', earlierVersion: '1.0.0', startVersion: '1.2.0', refusal: null },
    ]);
  });

  it.each<{ title: string; text: SpecAgedVersion; range: string; refusal: object | null; }>([
    {
      title: 'was unpublished',
      text: { version: '1.0.0', state: 'unpublished' },
      range: '^1.0.0',
      refusal: { kind: 'unpublished' },
    },
    {
      title: 'was refused',
      text: { version: '1.0.0', platform: 'refused' },
      range: '^1.0.0',
      refusal: { kind: 'not-accepted', state: 'refused' },
    },
    { title: 'does not fit', text: { version: '1.0.0' }, range: '^1.1.0', refusal: null },
  ])('names a package of the earlier lockfile alone whose version $title', async ({ text, range, refusal }) =>
  {
    const { inputs, plan } = await loadPlan({
      project: { dependencies: { http: '*' } },
      packages: {
        http: [{ version: '1.0.0', dependencies: { text: range } }, { version: '2.0.0' }],
        text: [text, { version: '1.1.0' }],
      },
      earlier: { http: '1.0.0', text: '1.0.0' },
      current: { http: '2.0.0' },
    });
    const base = getSpecValue(await loadStateGraph({ inputs: inputs, plan: plan, state: [0] }));

    expect(getSpecLockedVersions(getLockfile(base))).toEqual({ http: '1.0.0', text: '1.1.0' });
    expect(bisectEndToOutcome(plan, { kind: 'base-refused' })).toEqual({ kind: 'earlier-unreachable' });
    expect(plan.replacedStarts).toMatchObject([
      { name: 'text', earlierVersion: '1.0.0', startVersion: '1.1.0', refusal: refusal },
    ]);
  });

  it('starts a package that the base does not hold at its earlier version', async () =>
  {
    const fixture: SpecBisect = {
      ...httpNeedingJson,
      project: { dependencies: { http: '*' } },
      packages: {
        ...httpNeedingJson.packages,
        http: [{ version: '1.0.0' }, { version: '2.0.0', dependencies: { json: '*' } }],
      },
    };
    const { plan } = await loadPlan(fixture);

    expect(plan.replacedStarts).toEqual([]);
    expect(listChanges(plan)).toEqual([
      { versions: ['http 1.0.0 2.0.0'], needs: [] },
      { versions: ['json 1.0.0 2.0.0'], needs: [] },
    ]);
    expect(await loadStateVersions(fixture, [1, 0])).toEqual({ http: '2.0.0', json: '1.0.0' });
  });

  it('steps down through a downgrade', async () =>
  {
    const { plan } = await loadPlan({
      ...jsonAndYaml,
      packages: {
        ...jsonAndYaml.packages,
        json: [...listVersions('1.0.0', '1.1.0'), { version: '1.2.0', platform: 'refused' }, ...listVersions('2.0.0')],
      },
      earlier: { json: '2.0.0', yaml: '1.0.0' },
      current: { json: '1.0.0', yaml: '1.0.0' },
    });

    expect(plan.changes).toMatchObject([{ lastStep: 2 }]);
    expect(listSteps(plan)).toEqual([[{ json: '2.0.0' }, { json: '1.1.0' }, { json: '1.0.0' }]]);
    expect(plan.leftOut).toMatchObject([{ version: '1.2.0' }]);
  });

  it('puts a change behind the one it needs', async () =>
  {
    const { plan } = await loadPlan(httpNeedingJson);

    expect(listChanges(plan)).toEqual([
      { versions: ['json 1.0.0 2.0.0'], needs: [] },
      { versions: ['http 1.0.0 2.0.0'], needs: ['json'] },
    ]);
  });

  it('closes the needs over those of the needed ones', async () =>
  {
    const { plan } = await loadPlan({
      project: { dependencies: { api: '*', http: '*', json: '*' } },
      packages: {
        ...httpNeedingJson.packages,
        api: [
          { version: '1.0.0', dependencies: { http: '*' } },
          { version: '2.0.0', dependencies: { http: '^2.0.0' } },
        ],
      },
      earlier: { ...httpNeedingJson.earlier, api: '1.0.0' },
      current: { ...httpNeedingJson.current, api: '2.0.0' },
    });

    expect(listChanges(plan)).toEqual([
      { versions: ['json 1.0.0 2.0.0'], needs: [] },
      { versions: ['http 1.0.0 2.0.0'], needs: ['json'] },
      { versions: ['api 1.0.0 2.0.0'], needs: ['json', 'http'] },
    ]);
  });

  it('joins packages that need each other', async () =>
  {
    const { plan } = await loadPlan(httpWithJson);

    expect(listChanges(plan)).toEqual([{ versions: ['http 1.0.0 2.0.0', 'json 1.0.0 2.0.0'], needs: [] }]);
    expect(plan.changes[0]?.lastStep).toBe(3);
  });

  it('steps through the versions of packages that only fit together, the nearest that fit first', async () =>
  {
    const { inputs, plan } = await loadPlan(httpBeforeJson);
    const stepNumbers = Array.from({ length: (plan.changes[0]?.lastStep ?? 0) + 1 }, (_, step) => step);
    const steps = await Promise.all(stepNumbers.map(async (step) =>
    {
      const search = await loadStateGraph({ inputs: inputs, plan: plan, state: [step] });

      return getSpecLockedVersions(getLockfile(getSpecValue(search)));
    }));

    expect(plan.changes).toHaveLength(1);
    expect(steps).toEqual([
      { http: '1.0.0', json: '1.0.0' },
      { http: '1.5.0', json: '1.0.0' },
      { http: '1.5.0', json: '1.1.0' },
      { http: '1.5.0', json: '1.2.0' },
      { http: '2.0.0', json: '2.0.0' },
    ]);
  });

  it('steps down through a downgrade of packages that only fit together', async () =>
  {
    const { plan } = await loadPlan({
      ...httpBeforeJson,
      earlier: httpBeforeJson.current,
      current: httpBeforeJson.earlier,
    });

    expect(listSteps(plan)).toEqual([[
      { http: '2.0.0', json: '2.0.0' },
      { http: '1.5.0', json: '1.2.0' },
      { http: '1.0.0', json: '1.2.0' },
      { http: '1.0.0', json: '1.1.0' },
      { http: '1.0.0', json: '1.0.0' },
    ]]);
  });

  it('moves packages by pairs where no other versions fit, and tries each pair', async () =>
  {
    const { plan } = await loadPlan({
      ...httpWithJson,
      packages: {
        http: ['1.0.0', '2.0.0', '3.0.0'].map((version) => ({ version: version, dependencies: { json: version } })),
        json: ['1.0.0', '2.0.0', '3.0.0'].map((version) => ({ version: version, dependencies: { http: version } })),
      },
      current: { http: '3.0.0', json: '3.0.0' },
    });

    expect(listSteps(plan)).toEqual([[
      { http: '1.0.0', json: '1.0.0' },
      { http: '2.0.0', json: '2.0.0' },
      { http: '3.0.0', json: '3.0.0' },
    ]]);
  });

  it('holds what a group needs at its current version while it steps', async () =>
  {
    const { inputs, plan } = await loadPlan({
      project: { dependencies: { http: '*', json: '*', text: '*' } },
      packages: {
        http: [
          { version: '1.0.0', dependencies: { json: '^1.0.0' } },
          { version: '1.5.0', dependencies: { json: '^1.0.0', text: '^2.0.0' } },
          { version: '2.0.0', dependencies: { json: '^2.0.0', text: '^2.0.0' } },
        ],
        json: listVersions('1.0.0', '2.0.0'),
        text: listVersions('1.0.0', '2.0.0'),
      },
      earlier: { http: '1.0.0', json: '1.0.0', text: '1.0.0' },
      current: { http: '2.0.0', json: '2.0.0', text: '2.0.0' },
    });
    const middle = getSpecValue(await loadStateGraph({ inputs: inputs, plan: plan, state: [1, 1] }));

    expect(listChanges(plan)).toEqual([
      { versions: ['text 1.0.0 2.0.0'], needs: [] },
      { versions: ['http 1.0.0 2.0.0', 'json 1.0.0 2.0.0'], needs: ['text'] },
    ]);
    expect(getSpecLockedVersions(getLockfile(middle))).toEqual({ http: '1.5.0', json: '1.0.0', text: '2.0.0' });
  });

  it.each<{ title: string; http: SpecAgedVersion[]; passedOver: string; }>([
    {
      title: 'that no version of the others fits beside',
      http: [
        { version: '1.0.0', dependencies: { json: '~1.0.0' } },
        { version: '2.0.0', dependencies: { json: '^2.0.0' } },
      ],
      passedOver: 'json 1.1.0',
    },
    {
      title: 'whose dependency does not load',
      http: [
        { version: '1.0.0', dependencies: { json: '^1.0.0' } },
        { version: '1.5.0', dependencies: { json: '^1.0.0', zlib: '*' } },
        { version: '2.0.0', dependencies: { json: '^2.0.0' } },
      ],
      passedOver: 'http 1.5.0',
    },
  ])('passes over a version of a group $title, and lists it', async ({ http, passedOver }) =>
  {
    const { plan } = await loadPlan({
      ...httpWithJson,
      packages: { http: http, json: listVersions('1.0.0', '1.1.0', '2.0.0') },
    });

    expect(plan.leftOut.map(({ name, version, reason }) => `${name} ${version} ${reason.kind}`))
      .toEqual([`${passedOver} passed-over`]);
    expect(listSteps(plan)[0]?.at(-1)).toEqual({ http: '2.0.0', json: '2.0.0' });
  });

  it('puts a change without a graph of its own last, and claims no needs of it', async () =>
  {
    const { plan } = await loadPlan({
      ...jsonAndYaml,
      packages: { ...jsonAndYaml.packages, json: [{ version: '1.0.0' }, { version: '2.0.0', platform: 'refused' }] },
    });

    expect(listChanges(plan)).toEqual([
      { versions: ['yaml 1.0.0 1.1.0'], needs: [] },
      { versions: ['json 1.0.0 2.0.0'], needs: [] },
    ]);
  });

  it('puts a change whose search gave up behind every other one but those that need it', async () =>
  {
    const names = Object.keys(contradictingPackages);
    const oldestVersions = Object.fromEntries(names.map((name) => [name, '0.1.0']));
    // Beside a contradicting version none of the others stands at its oldest one, so only all of the oldest fit.
    const trappingPackages: SpecBisect['packages'] = Object.fromEntries(
      Object.entries(contradictingPackages).map(([name, versions]) =>
      {
        const trappingVersions = versions.map(({ version, dependencies = {} }) =>
        {
          const ranges = Object.entries(dependencies).map(([below, range]): [string, string] =>
          {
            return [below, `>=1.0.0 ${range}`];
          });

          return { version: version, dependencies: Object.fromEntries(ranges) };
        });

        return [name, [...trappingVersions, { version: '0.1.0' }]];
      }),
    );
    const { plan } = await loadPlan({
      project: { dependencies: { http: '*', json: '*', yaml: '*' } },
      packages: {
        ...trappingPackages,
        http: [{ version: '1.0.0' }, { version: '2.0.0', dependencies: { json: '^2.0.0', ...oldestVersions } }],
        json: [
          { version: '1.0.0' },
          { version: '2.0.0', dependencies: Object.fromEntries(names.map((name) => [name, '*'])) },
        ],
        yaml: listVersions('1.0.0', '1.1.0'),
      },
      earlier: { http: '1.0.0', json: '1.0.0', yaml: '1.0.0' },
      current: { http: '2.0.0', json: '2.0.0', yaml: '1.1.0' },
    });

    expect(listChanges(plan)).toEqual([
      { versions: ['yaml 1.0.0 1.1.0'], needs: [] },
      { versions: ['json 1.0.0 2.0.0'], needs: [] },
      { versions: ['http 1.0.0 2.0.0'], needs: ['json'] },
    ]);
  });

  it.each<{ title: string; fixture: SpecBisect; end: string; }>([
    {
      title: 'finds no graph',
      fixture: {
        ...httpNeedingJson,
        project: { dependencies: { http: '*', json: '*', text: '*' } },
        packages: { ...httpNeedingJson.packages, text: [{ version: '1.0.0', state: 'unpublished' }] },
        earlier: { ...httpNeedingJson.earlier, text: '1.0.0' },
        current: { ...httpNeedingJson.current, text: '1.0.0' },
      },
      end: 'no-graph',
    },
    {
      title: 'gives up',
      fixture: {
        ...httpNeedingJson,
        project: { dependencies: { http: '*', json: '*', ...buildContradictingRootRanges(13) } },
        packages: { ...httpNeedingJson.packages, ...contradictingPackages },
      },
      end: 'gave-up',
    },
  ])('keeps every moved package a change from its earlier version where the base $title', async ({ fixture, end }) =>
  {
    const { inputs, plan } = await loadPlan(fixture);

    expect(listChanges(plan)).toEqual([
      { versions: ['http 1.0.0 2.0.0'], needs: [] },
      { versions: ['json 1.0.0 2.0.0'], needs: [] },
    ]);
    expect(plan.replacedStarts).toEqual([]);
    expect(getSpecValue(await loadStateGraph({ inputs: inputs, plan: plan, state: [0, 0] }))).toEqual({ kind: end });
  });

  it.each(['earlier', 'current'] as const)('ends where an integrity of the %s lockfile differs', async (side) =>
  {
    const inputs = buildSpecBisectInputs(jsonAndYaml);
    const tampered = lockfileFormat2Schema.parse({
      formatVersion: 2,
      packages: {
        json: {
          source: 'registry',
          version: jsonAndYaml[side].json,
          integrity: buildSpecIntegrity('json', '9.9.9'),
          dependencies: [],
        },
      },
    });
    const packages = { ...inputs[side].packages, ...tampered.packages };
    const plan = await planBisect({ ...inputs, [side]: { ...inputs[side], packages: packages } });

    expect(getSpecError(plan).code).toBe('integrity-mismatch');
  });

  it('ends with the error of a document that does not load', async () =>
  {
    const inputs = buildSpecBisectInputs({ ...jsonAndYaml, packages: { json: listVersions('1.0.0', '2.0.0') } });

    expect(getSpecError(await planBisect(inputs))).toEqual(specDocumentError);
  });
});

describe('loadStateGraph', () =>
{
  it('answers the lockfile of the project for the current state, also where no graph stands today', async () =>
  {
    const { inputs, plan } = await loadPlan({
      ...jsonAndYaml,
      packages: { ...jsonAndYaml.packages, json: [{ version: '1.0.0' }, { version: '2.0.0', platform: 'refused' }] },
    });
    const search = await loadStateGraph({ inputs: inputs, plan: plan, state: [1, 1] });

    expect(getLockfile(getSpecValue(search))).toBe(inputs.current);
  });

  it('holds each changed package at the version of its step', async () =>
  {
    expect(await loadStateVersions(jsonAndYaml, [2, 0])).toEqual({ json: '1.2.0', yaml: '1.0.0' });
    expect(await loadStateVersions(jsonAndYaml, [0, 1])).toEqual({ json: '1.0.0', yaml: '1.1.0' });
  });

  it('holds a package that starts at its current version there', async () =>
  {
    const fixture: SpecBisect = {
      ...jsonAndYaml,
      packages: {
        json: [{ version: '1.0.0', platform: 'refused' }, { version: '2.0.0' }, { version: '3.0.0' }],
        yaml: listVersions('1.0.0', '1.1.0', '1.2.0'),
      },
    };

    expect(await loadStateVersions(fixture, [0])).toEqual({ json: '2.0.0', yaml: '1.0.0' });
  });

  it('finds no graph for a version that a range keeps out', async () =>
  {
    const fixture: SpecBisect = {
      ...jsonAndYaml,
      project: { dependencies: { json: '1.0.0 || >=1.2.0', yaml: '*' } },
    };

    expect(await loadGraph(fixture, [1, 0])).toEqual({ kind: 'no-graph' });
  });

  it('holds every package of a group at the version of its step', async () =>
  {
    const fixture: SpecBisect = {
      ...httpWithJson,
      packages: {
        http: [
          { version: '1.0.0', dependencies: { json: '~1.0.0' } },
          { version: '1.5.0', dependencies: { json: '>=1.1.0 <2.0.0' } },
          { version: '2.0.0', dependencies: { json: '^2.0.0' } },
          { version: '3.0.0', dependencies: { json: '*' } },
        ],
        json: listVersions('1.0.0', '1.1.0', '1.2.0', '2.0.0'),
      },
    };

    expect(await loadStateVersions(fixture, [1])).toEqual({ http: '1.5.0', json: '1.1.0' });
    expect(await loadStateVersions(fixture, [2])).toEqual({ http: '1.5.0', json: '1.2.0' });
  });

  // text stands in the earlier lockfile alone, and zlib in the current one.
  const buildSwappingFixture = (textRange: string): SpecBisect =>
  {
    return {
      project: { dependencies: { http: '*', json: '*' } },
      packages: {
        http: [
          { version: '1.0.0', dependencies: { text: textRange } },
          { version: '2.0.0', dependencies: { zlib: '*' } },
        ],
        json: listVersions('1.0.0', '1.1.0'),
        text: listVersions('1.0.0', '1.1.0'),
        zlib: listVersions('1.0.0', '1.1.0'),
      },
      earlier: { http: '1.0.0', json: '1.0.0', text: '1.0.0' },
      current: { http: '2.0.0', json: '1.1.0', zlib: '1.0.0' },
    };
  };

  it('prefers the known version of a package that one lockfile lacks', async () =>
  {
    const fixture = buildSwappingFixture('*');

    expect(await loadStateVersions(fixture, [0, 0])).toEqual({ http: '1.0.0', json: '1.0.0', text: '1.0.0' });
    expect(await loadStateVersions(fixture, [1, 0])).toEqual({ http: '2.0.0', json: '1.0.0', zlib: '1.0.0' });
  });

  it('takes another version of such a package where the known one does not fit', async () =>
  {
    expect(await loadStateVersions(buildSwappingFixture('^1.1.0'), [0, 1])).toMatchObject({ text: '1.1.0' });
  });
});

describe('listStateVersions', () =>
{
  it('lists each changed package the lockfile of the state holds', async () =>
  {
    const { inputs, plan } = await loadPlan(jsonAndYaml);

    expect(listStateVersions({ plan: plan, state: [3, 1], lockfile: inputs.current }))
      .toEqual([{ name: 'json', version: '2.0.0' }, { name: 'yaml', version: '1.1.0' }]);
  });

  it('lists the versions of the plan for a state without a graph', async () =>
  {
    const { plan } = await loadPlan(jsonAndYaml);
    const joined = await loadPlan(httpWithJson);

    expect(listStateVersions({ plan: plan, state: [1, 0], lockfile: null }))
      .toEqual([{ name: 'json', version: '1.1.0' }, { name: 'yaml', version: '1.0.0' }]);
    expect(listStateVersions({ plan: joined.plan, state: [1], lockfile: null }))
      .toEqual([{ name: 'http', version: '1.0.0' }, { name: 'json', version: '1.1.0' }]);
  });
});
