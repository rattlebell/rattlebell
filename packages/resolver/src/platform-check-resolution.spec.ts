import { describe, expect, it, vi } from 'vitest';

import type { RattleRevision } from '@rattlebell/contract/toolchains';

import type { PendingCheck, PlatformCheckResolution, VersionFacts } from './platform-check-resolution.ts';

import { overridesSchema } from '@rattlebell/contract/manifest';
import { packageNameSchema } from '@rattlebell/contract/names';
import { dependencyCombinationSchema } from '@rattlebell/contract/platform-checks';
import { rattleRevisionSchema } from '@rattlebell/contract/toolchains';
import { versionSchema } from '@rattlebell/contract/versions';

import { resolvePlatformCheck } from './platform-check-resolution.ts';

const rattle = rattleRevisionSchema.parse('a'.repeat(40));
const otherRattle = rattleRevisionSchema.parse('b'.repeat(40));

const buildVersion = (version: string, params: {
  dependencies?: Record<string, string>;
  acceptedWith?: Record<string, string>[];
  pendingCheck?: PendingCheck;
  checkedUnder?: RattleRevision;
}): VersionFacts =>
{
  return {
    version: versionSchema.parse(version),
    state: 'published',
    yank: null,
    dependencies: overridesSchema.parse(params.dependencies ?? {}),
    platformChecks: {
      [params.checkedUnder ?? rattle]: {
        acceptedCombinations: (params.acceptedWith ?? []).map((combination) =>
        {
          return dependencyCombinationSchema.parse(combination);
        }),
        pendingCheck: params.pendingCheck ?? null,
      },
    },
  };
};

const buildAccepted = (version: string): VersionFacts =>
{
  return buildVersion(version, { acceptedWith: [{}] });
};

const buildQueued = (version: string): VersionFacts =>
{
  return buildVersion(version, { pendingCheck: { kind: 'queued' } });
};

// Refused and undecided are one case here: never accepted, and no check to come.
const buildUnaccepted = (version: string): VersionFacts =>
{
  return buildVersion(version, {});
};

const buildRunningCheck = (dependencies: Record<string, string>): PendingCheck =>
{
  return { kind: 'running', dependencies: dependencyCombinationSchema.parse(dependencies) };
};

const buildLoadVersions = (packages: Record<string, VersionFacts[]>) =>
{
  const versionsByName = new Map(Object.entries(packages));

  return vi.fn((name: string): Promise<VersionFacts[]> => Promise.resolve(versionsByName.get(name) ?? []));
};

const resolve = async (
  dependencies: Record<string, string>,
  loadVersions: (name: string) => Promise<VersionFacts[]>,
): Promise<PlatformCheckResolution> =>
{
  return await resolvePlatformCheck({
    name: packageNameSchema.parse('text'),
    version: versionSchema.parse('1.0.0'),
    dependencies: overridesSchema.parse(dependencies),
    rattle: rattle,
    loadVersions: loadVersions,
  });
};

type ResolutionCase = {
  behaviour: string;
  dependencies: Record<string, string>;
  packages: Record<string, VersionFacts[]>;
};

const bothArrays = [buildAccepted('1.0.0'), buildAccepted('1.1.0')];

const circlePackages = {
  map: [
    buildAccepted('1.0.0'),
    buildVersion('1.1.0', { dependencies: { queue: '^1.0.0' }, pendingCheck: { kind: 'queued' } }),
  ],
  queue: [
    buildAccepted('1.0.0'),
    buildVersion('1.1.0', { dependencies: { pipe: '^1.0.0' }, pendingCheck: { kind: 'queued' } }),
  ],
  pipe: [
    buildAccepted('1.0.0'),
    buildVersion('1.1.0', { dependencies: { map: '^1.0.0' }, pendingCheck: { kind: 'queued' } }),
  ],
};

describe('resolvePlatformCheck, answered with the versions to build with', () =>
{
  const cases: (ResolutionCase & { resolved: Record<string, string>; })[] = [
    {
      behaviour: 'no version for a version without dependencies',
      dependencies: {},
      packages: {},
      resolved: {},
    },
    {
      behaviour: 'the newest accepted version of the range, whatever the order of the rows',
      dependencies: { array: '^1.0.0' },
      packages: { array: [buildAccepted('1.9.0'), buildAccepted('2.0.0'), buildAccepted('1.10.0')] },
      resolved: { array: '1.10.0' },
    },
    {
      behaviour: 'the older version of a shared package that both above it were accepted with',
      dependencies: { map: '^1.0.0', queue: '^1.0.0' },
      packages: {
        array: bothArrays,
        map: [buildVersion('1.0.0', {
          dependencies: { array: '^1.0.0' },
          acceptedWith: [{ array: '1.1.0' }, { array: '1.0.0' }],
        })],
        queue: [buildVersion('1.0.0', { dependencies: { array: '^1.0.0' }, acceptedWith: [{ array: '1.0.0' }] })],
      },
      resolved: { array: '1.0.0', map: '1.0.0', queue: '1.0.0' },
    },
    {
      behaviour: 'an older accepted version beside a refused or undecided newest one',
      dependencies: { array: '^1.0.0' },
      packages: { array: [buildAccepted('1.0.0'), buildUnaccepted('1.1.0')] },
      resolved: { array: '1.0.0' },
    },
    {
      behaviour: 'an older version beside a newest one that is yanked and another that is unpublished',
      dependencies: { array: '^1.0.0' },
      packages: {
        array: [
          buildAccepted('1.0.0'),
          { ...buildAccepted('1.1.0'), yank: { message: 'broken' } },
          { ...buildAccepted('1.2.0'), state: 'unpublished' },
        ],
      },
      resolved: { array: '1.0.0' },
    },
    {
      behaviour: 'an older version beside a newest one accepted under another toolchain only',
      dependencies: { array: '^1.0.0' },
      packages: {
        array: [buildAccepted('1.0.0'), buildVersion('1.1.0', { acceptedWith: [{}], checkedUnder: otherRattle })],
      },
      resolved: { array: '1.0.0' },
    },
    {
      behaviour: 'the newest version beside an older pending one',
      dependencies: { array: '^1.0.0' },
      packages: { array: [buildQueued('1.0.0'), buildAccepted('1.1.0')] },
      resolved: { array: '1.1.0' },
    },
    {
      behaviour: 'an accepted version beside a pending one outside the range',
      dependencies: { array: '^1.0.0' },
      packages: { array: [buildAccepted('1.0.0'), buildQueued('2.0.0')] },
      resolved: { array: '1.0.0' },
    },
    {
      behaviour: 'a version whose further check the ranges beside it rule out',
      dependencies: { array: '=1.0.0', map: '^1.0.0' },
      packages: {
        array: bothArrays,
        map: [buildVersion('1.0.0', {
          dependencies: { array: '^1.0.0' },
          acceptedWith: [{ array: '1.0.0' }],
          pendingCheck: { kind: 'queued' },
        })],
      },
      resolved: { array: '1.0.0', map: '1.0.0' },
    },
    {
      behaviour: 'an older version beside a pending one that needs a refused package',
      dependencies: { map: '^1.0.0' },
      packages: {
        array: [buildAccepted('1.0.0'), buildUnaccepted('2.0.0')],
        map: [
          buildAccepted('1.0.0'),
          buildVersion('1.1.0', { dependencies: { array: '^2.0.0' }, pendingCheck: { kind: 'queued' } }),
        ],
      },
      resolved: { map: '1.0.0' },
    },
    {
      // The further check of map with array 1.1.0 was refused, and pipe 1.1.0 needs exactly that pair.
      behaviour: 'an older version beside a pending one that only a refused combination could carry',
      dependencies: { pipe: '^1.0.0' },
      packages: {
        array: bothArrays,
        map: [buildVersion('1.1.0', { dependencies: { array: '^1.0.0' }, acceptedWith: [{ array: '1.0.0' }] })],
        pipe: [
          buildAccepted('1.0.0'),
          buildVersion('1.1.0', {
            dependencies: { array: '=1.1.0', map: '^1.0.0' },
            pendingCheck: { kind: 'queued' },
          }),
        ],
      },
      resolved: { pipe: '1.0.0' },
    },
    {
      behaviour: 'a package named like a member of every object',
      dependencies: { constructor: '^1.0.0' },
      packages: { constructor: [buildAccepted('1.0.0')] },
      resolved: { constructor: '1.0.0' },
    },
  ];

  it.each(cases)('takes $behaviour', async ({ dependencies, packages, resolved }) =>
  {
    expect(await resolve(dependencies, buildLoadVersions(packages)))
      .toEqual({ kind: 'resolved', dependencies: resolved });
  });
});

describe('resolvePlatformCheck, answered with a wait', () =>
{
  const cases: (ResolutionCase & { waitsFor: { name: string; version: string; }[]; })[] = [
    {
      behaviour: 'a pending newest version beside an older accepted one',
      dependencies: { array: '^1.0.0' },
      packages: { array: [buildAccepted('1.0.0'), buildQueued('1.1.0')] },
      waitsFor: [{ name: 'array', version: '1.1.0' }],
    },
    {
      behaviour: 'every pending version of the graph, by name',
      dependencies: { queue: '^1.0.0', array: '^1.0.0', map: '^1.0.0' },
      packages: {
        array: [buildQueued('1.0.0')],
        map: [buildAccepted('1.0.0')],
        queue: [buildQueued('1.0.0')],
      },
      waitsFor: [{ name: 'array', version: '1.0.0' }, { name: 'queue', version: '1.0.0' }],
    },
    {
      behaviour: 'a pending version further down, whose acceptance queues a further check above it',
      dependencies: { map: '^1.0.0' },
      packages: {
        array: [buildAccepted('1.0.0'), buildQueued('1.1.0')],
        map: [buildVersion('1.0.0', { dependencies: { array: '^1.0.0' }, acceptedWith: [{ array: '1.0.0' }] })],
      },
      waitsFor: [{ name: 'array', version: '1.1.0' }],
    },
    {
      // map 1.1.0 was refused with array 1.1.0, so the graph holds array 1.0.0, which queue 1.1.0 needs.
      behaviour: 'a pending version beside one that keeps the graph at an older combination',
      dependencies: { array: '^1.0.0', map: '^1.0.0', queue: '^1.0.0' },
      packages: {
        array: bothArrays,
        map: [buildVersion('1.1.0', { dependencies: { array: '^1.0.0' }, acceptedWith: [{ array: '1.0.0' }] })],
        queue: [
          buildVersion('1.0.0', {
            dependencies: { array: '^1.0.0' },
            acceptedWith: [{ array: '1.0.0' }, { array: '1.1.0' }],
          }),
          buildVersion('1.1.0', { dependencies: { array: '=1.0.0' }, pendingCheck: { kind: 'queued' } }),
        ],
      },
      waitsFor: [{ name: 'queue', version: '1.1.0' }],
    },
    ...[
      { beside: 'no accepted one', olderMaps: [] },
      {
        beside: 'an older accepted one',
        olderMaps: [
          buildVersion('1.0.0', { dependencies: { array: '^1.0.0' }, acceptedWith: [{ array: '1.0.0' }] }),
        ],
      },
    ].map(({ beside, olderMaps }) =>
    {
      return {
        behaviour: `a version whose check runs with the older version the range asks for, beside ${beside}`,
        dependencies: { array: '=1.0.0', map: '^1.0.0' },
        packages: {
          array: [buildAccepted('1.0.0'), buildQueued('1.1.0')],
          map: [
            ...olderMaps,
            buildVersion('1.1.0', {
              dependencies: { array: '^1.0.0' },
              pendingCheck: buildRunningCheck({ array: '1.0.0' }),
            }),
          ],
        },
        waitsFor: [{ name: 'map', version: '1.1.0' }],
      };
    }),
    {
      behaviour: 'the check after a running one, once a newer version below is accepted',
      dependencies: { map: '^1.0.0' },
      packages: {
        array: bothArrays,
        map: [buildVersion('1.0.0', {
          dependencies: { array: '^1.0.0' },
          pendingCheck: buildRunningCheck({ array: '1.0.0' }),
        })],
      },
      waitsFor: [{ name: 'map', version: '1.0.0' }],
    },
    {
      behaviour: 'one version of packages that depend on each other in a circle',
      dependencies: { map: '^1.0.0' },
      packages: circlePackages,
      waitsFor: [{ name: 'map', version: '1.1.0' }],
    },
    {
      behaviour: 'nothing it could name while every version of the range is refused or undecided',
      dependencies: { array: '^1.0.0' },
      packages: { array: [buildUnaccepted('1.0.0'), buildUnaccepted('1.1.0')] },
      waitsFor: [],
    },
    {
      behaviour: 'nothing it could name while the only version is accepted under another toolchain',
      dependencies: { array: '^1.0.0' },
      packages: { array: [buildVersion('1.0.0', { acceptedWith: [{}], checkedUnder: otherRattle })] },
      waitsFor: [],
    },
    {
      behaviour: 'nothing it could name while two packages were accepted with different versions of a shared one',
      dependencies: { map: '^1.0.0', queue: '^1.0.0' },
      packages: {
        array: bothArrays,
        map: [buildVersion('1.0.0', { dependencies: { array: '^1.0.0' }, acceptedWith: [{ array: '1.0.0' }] })],
        queue: [buildVersion('1.0.0', { dependencies: { array: '^1.0.0' }, acceptedWith: [{ array: '1.1.0' }] })],
      },
      waitsFor: [],
    },
  ];

  it.each(cases)('waits for $behaviour', async ({ dependencies, packages, waitsFor }) =>
  {
    expect(await resolve(dependencies, buildLoadVersions(packages))).toEqual({ kind: 'waiting', waitsFor: waitsFor });
  });
});

describe('resolvePlatformCheck, answered with the code of the resolver', () =>
{
  const cases: (ResolutionCase & { code: string; })[] = [
    {
      behaviour: 'no version satisfies the range',
      dependencies: { array: '^2.0.0' },
      packages: { array: [buildAccepted('1.0.0')] },
      code: 'version-unsatisfied',
    },
    {
      behaviour: 'the registry does not hold the package',
      dependencies: { array: '^1.0.0' },
      packages: {},
      code: 'version-unsatisfied',
    },
    {
      behaviour: 'every version of the range is unpublished',
      dependencies: { array: '^1.0.0' },
      packages: { array: [{ ...buildAccepted('1.0.0'), state: 'unpublished' }] },
      code: 'version-unsatisfied',
    },
    {
      behaviour: 'every version of the range is yanked',
      dependencies: { array: '^1.0.0' },
      packages: { array: [{ ...buildAccepted('1.0.0'), yank: { message: 'broken' } }, buildAccepted('2.0.0')] },
      code: 'version-yanked',
    },
    {
      behaviour: 'the ranges on a shared package contradict each other',
      dependencies: { array: '=1.1.0', map: '^1.0.0' },
      packages: {
        array: bothArrays,
        map: [buildVersion('1.0.0', { dependencies: { array: '=1.0.0' }, acceptedWith: [{ array: '1.0.0' }] })],
      },
      code: 'resolution-conflict',
    },
    {
      behaviour: 'a package below depends on the checked one',
      dependencies: { map: '^1.0.0' },
      packages: {
        map: [buildVersion('1.0.0', { dependencies: { text: '^1.0.0' }, pendingCheck: { kind: 'queued' } })],
      },
      code: 'resolution-conflict',
    },
  ];

  it.each(cases)('answers $code when $behaviour', async ({ dependencies, packages, code }) =>
  {
    expect(await resolve(dependencies, buildLoadVersions(packages))).toEqual({ kind: 'unresolvable', code: code });
  });
});

describe('resolvePlatformCheck', () =>
{
  it('moves a new version at the bottom of a chain up level by level', async () =>
  {
    const buildPackages = (map: Parameters<typeof buildVersion>[1]) =>
    {
      return buildLoadVersions({
        array: bothArrays,
        map: [buildVersion('1.0.0', { ...map, dependencies: { array: '^1.0.0' } })],
      });
    };
    const beforeCheck = buildPackages({ acceptedWith: [{ array: '1.0.0' }], pendingCheck: { kind: 'queued' } });
    const afterCheck = buildPackages({ acceptedWith: [{ array: '1.1.0' }, { array: '1.0.0' }] });

    // What the check of map asks, then the version above it before and after that check.
    expect(await resolve({ array: '^1.0.0' }, beforeCheck))
      .toEqual({ kind: 'resolved', dependencies: { array: '1.1.0' } });
    expect(await resolve({ map: '^1.0.0' }, beforeCheck))
      .toEqual({ kind: 'waiting', waitsFor: [{ name: 'map', version: '1.0.0' }] });
    expect(await resolve({ map: '^1.0.0' }, afterCheck))
      .toEqual({ kind: 'resolved', dependencies: { array: '1.1.0', map: '1.0.0' } });
  });

  it.each([
    { name: 'map', below: 'queue' },
    { name: 'queue', below: 'pipe' },
    { name: 'pipe', below: 'map' },
  ])('builds $name of a circle with the accepted $below below it, so no check waits for another', async (circle) =>
  {
    const resolution = await resolvePlatformCheck({
      name: packageNameSchema.parse(circle.name),
      version: versionSchema.parse('1.1.0'),
      dependencies: overridesSchema.parse({ [circle.below]: '^1.0.0' }),
      rattle: rattle,
      loadVersions: buildLoadVersions(circlePackages),
    });

    expect(resolution).toEqual({ kind: 'resolved', dependencies: { [circle.below]: '1.0.0' } });
  });

  it('loads each package once, also when it searches a second time by the ranges alone', async () =>
  {
    const loadVersions = buildLoadVersions({
      array: [buildUnaccepted('1.0.0')],
      map: [buildVersion('1.0.0', { dependencies: { array: '^1.0.0' }, pendingCheck: { kind: 'queued' } })],
    });

    expect(await resolve({ array: '^1.0.0', map: '^1.0.0' }, loadVersions)).toEqual({ kind: 'waiting', waitsFor: [] });
    expect(loadVersions.mock.calls.toSorted()).toEqual([['array'], ['map']]);
  });

  it('passes on the failure of a read', async () =>
  {
    await expect(resolve({ array: '^1.0.0' }, () => Promise.reject(new Error('The rows cannot be read.'))))
      .rejects.toThrow('The rows cannot be read.');
  });
});
