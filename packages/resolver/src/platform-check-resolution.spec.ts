import { describe, expect, it, vi } from 'vitest';

import type { CompilerCommit } from '@rattlebell/contract/compilers';

import type {
  CheckedVersionFacts,
  PendingCheck,
  PlatformCheckResolution,
  VersionFacts,
} from './platform-check-resolution.ts';

import { dependencyCombinationSchema } from '@rattlebell/contract/checks';
import { compilerCommitSchema } from '@rattlebell/contract/compilers';
import { overridesSchema } from '@rattlebell/contract/manifest';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import { buildContradictingDependencies, buildContradictingRootRanges } from './contradicting-packages.fixtures.ts';
import { resolveCheckDependencies, resolvePlatformCheck } from './platform-check-resolution.ts';

const buildVersion = (version: string, params: {
  dependencies?: Record<string, string>;
  acceptedWith?: Record<string, string>[];
  pendingCheck?: PendingCheck;
}): CheckedVersionFacts =>
{
  return {
    version: versionSchema.parse(version),
    state: 'published',
    yank: null,
    dependencies: overridesSchema.parse(params.dependencies ?? {}),
    checkFacts: {
      acceptedCombinations: (params.acceptedWith ?? []).map((combination) =>
      {
        return dependencyCombinationSchema.parse(combination);
      }),
      pendingCheck: params.pendingCheck ?? null,
    },
  };
};

const buildAccepted = (version: string): CheckedVersionFacts =>
{
  return buildVersion(version, { acceptedWith: [{}] });
};

const buildQueued = (version: string): CheckedVersionFacts =>
{
  return buildVersion(version, { pendingCheck: { kind: 'queued' } });
};

// Refused and undecided are one case here: never accepted, and no check to come.
const buildUnaccepted = (version: string): CheckedVersionFacts =>
{
  return buildVersion(version, {});
};

// What another compiler answered reaches no caller, so the version stands without facts.
const buildUnchecked = (version: string): CheckedVersionFacts =>
{
  return { ...buildVersion(version, {}), checkFacts: null };
};

const buildRunningCheck = (dependencies: Record<string, string>): PendingCheck =>
{
  return { kind: 'running', dependencies: dependencyCombinationSchema.parse(dependencies) };
};

const buildLoadVersions = (packages: Record<string, CheckedVersionFacts[]>) =>
{
  const versionsByName = new Map(Object.entries(packages));

  return vi.fn((name: string): Promise<CheckedVersionFacts[]> => Promise.resolve(versionsByName.get(name) ?? []));
};

const resolve = async (
  dependencies: Record<string, string>,
  loadVersions: (name: string) => Promise<CheckedVersionFacts[]>,
): Promise<PlatformCheckResolution> =>
{
  return await resolveCheckDependencies({
    name: packageNameSchema.parse('text'),
    version: versionSchema.parse('1.0.0'),
    dependencies: overridesSchema.parse(dependencies),
    loadVersions: loadVersions,
  });
};

type ResolutionCase = {
  behaviour: string;
  dependencies: Record<string, string>;
  packages: Record<string, CheckedVersionFacts[]>;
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

// No older map or queue stands in for the first ones, so in this circle each check awaits another one.
const buildStuckCirclePackages = (queueCheck: PendingCheck): Record<string, CheckedVersionFacts[]> =>
{
  return {
    map: [buildVersion('1.0.0', { dependencies: { array: '^1.0.0' }, pendingCheck: { kind: 'queued' } })],
    array: [
      buildAccepted('1.0.0'),
      buildVersion('1.1.0', { dependencies: { queue: '^1.0.0' }, pendingCheck: { kind: 'queued' } }),
    ],
    queue: [buildVersion('1.0.0', { dependencies: { pipe: '^1.0.0' }, pendingCheck: queueCheck })],
    pipe: [
      buildAccepted('1.0.0'),
      buildVersion('1.1.0', { dependencies: { map: '^1.0.0' }, pendingCheck: { kind: 'queued' } }),
    ],
  };
};

// The circle leads through map 1.1.0 alone, so text above it could build with the accepted map 1.0.0 at once.
const buildPackagesAboveStuckCircle = (): Record<string, CheckedVersionFacts[]> =>
{
  return {
    ...buildStuckCirclePackages({ kind: 'queued' }),
    map: [
      buildAccepted('1.0.0'),
      buildVersion('1.1.0', { dependencies: { array: '^1.0.0' }, pendingCheck: { kind: 'queued' } }),
    ],
    pipe: [
      buildAccepted('1.0.0'),
      buildVersion('1.1.0', { dependencies: { map: '^1.1.0' }, pendingCheck: { kind: 'queued' } }),
    ],
    text: [buildVersion('1.0.0', { dependencies: { map: '^1.0.0' }, pendingCheck: { kind: 'queued' } })],
  };
};

// Each package requires the next one, the last one what is given, and every check is queued.
const buildQueuedChain = (
  packageCount: number,
  lastDependencies: Record<string, string> = {},
): Record<string, CheckedVersionFacts[]> =>
{
  const names = Array.from({ length: packageCount }, (_, i) => `p${String(i).padStart(3, '0')}`);

  return Object.fromEntries(names.map((name, i) =>
  {
    const nextName = names[i + 1];
    const dependencies = nextName === undefined ? lastDependencies : { [nextName]: '^1.0.0' };

    return [name, [buildVersion('1.0.0', { dependencies: dependencies, pendingCheck: { kind: 'queued' } })]];
  }));
};

// The check of a version the packages hold themselves.
const resolveCheckOf = async (params: {
  name: string;
  version: string;
  packages: Record<string, CheckedVersionFacts[]>;
}): Promise<PlatformCheckResolution> =>
{
  const checked = params.packages[params.name]?.find((candidate) => candidate.version === params.version);

  if (checked === undefined)
  {
    throw new Error(`The packages hold no ${params.name}@${params.version}.`);
  }

  return await resolveCheckDependencies({
    name: packageNameSchema.parse(params.name),
    version: checked.version,
    dependencies: checked.dependencies,
    loadVersions: buildLoadVersions(params.packages),
  });
};

// Asks every queued check on the same state, then accepts each resolved one with its versions, which it returns.
const playCheckRound = async (
  packages: Record<string, CheckedVersionFacts[]>,
): Promise<Record<string, Record<string, string>>> =>
{
  const pending = Object.entries(packages).flatMap(([name, versions]) =>
  {
    return versions
      .filter((version) => version.checkFacts?.pendingCheck?.kind === 'queued')
      .map((version) => ({ name: name, version: version }));
  });
  const answers = await Promise.all(pending.map(async ({ name, version }) =>
  {
    const resolution = await resolveCheckOf({ name: name, version: version.version, packages: packages });

    return { name: name, version: version, resolution: resolution };
  }));
  const accepted: Record<string, Record<string, string>> = {};

  for (const { name, version, resolution } of answers)
  {
    if (resolution.kind === 'resolved')
    {
      version.checkFacts = { acceptedCombinations: [resolution.dependencies], pendingCheck: null };
      accepted[`${name}@${version.version}`] = resolution.dependencies;
    }
  }

  return accepted;
};

describe('resolveCheckDependencies, answered with the versions to build with', () =>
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
      behaviour: 'an older version beside a newest one without a check of the compiler',
      dependencies: { array: '^1.0.0' },
      packages: { array: [buildAccepted('1.0.0'), buildUnchecked('1.1.0')] },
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

describe('resolveCheckDependencies, answered with a wait', () =>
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
      behaviour: 'every pending version below it in a circle where each check awaits another one',
      dependencies: { map: '^1.0.0' },
      packages: buildStuckCirclePackages({ kind: 'queued' }),
      waitsFor: [
        { name: 'array', version: '1.1.0' },
        { name: 'map', version: '1.0.0' },
        { name: 'queue', version: '1.0.0' },
      ],
    },
    {
      behaviour: 'the newer version in such a circle beside an older accepted one',
      dependencies: { map: '^1.0.0' },
      packages: buildPackagesAboveStuckCircle(),
      waitsFor: [
        { name: 'array', version: '1.1.0' },
        { name: 'map', version: '1.1.0' },
        { name: 'queue', version: '1.0.0' },
      ],
    },
    {
      behaviour: 'nothing it could name while every version of the range is refused or undecided',
      dependencies: { array: '^1.0.0' },
      packages: { array: [buildUnaccepted('1.0.0'), buildUnaccepted('1.1.0')] },
      waitsFor: [],
    },
    {
      behaviour: 'nothing it could name while the only version has no check of the compiler',
      dependencies: { array: '^1.0.0' },
      packages: { array: [buildUnchecked('1.0.0')] },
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

describe('resolveCheckDependencies, answered with the code of the resolver', () =>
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

describe('resolveCheckDependencies', () =>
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
    expect(await resolveCheckOf({ name: circle.name, version: '1.1.0', packages: circlePackages }))
      .toEqual({ kind: 'resolved', dependencies: { [circle.below]: '1.0.0' } });
  });

  it.each([
    { name: 'map', resolved: { array: '1.0.0' } },
    { name: 'queue', resolved: { pipe: '1.0.0' } },
  ])('starts the check of $name in a circle where each check awaits another one', async ({ name, resolved }) =>
  {
    const packages = buildStuckCirclePackages({ kind: 'queued' });

    expect(await resolveCheckOf({ name: name, version: '1.0.0', packages: packages }))
      .toEqual({ kind: 'resolved', dependencies: resolved });
  });

  it.each([
    { name: 'array', awaited: { name: 'queue', version: '1.0.0' } },
    { name: 'pipe', awaited: { name: 'map', version: '1.0.0' } },
  ])('names $awaited.name as what the check of $name waits for in such a circle', async ({ name, awaited }) =>
  {
    const packages = buildStuckCirclePackages({ kind: 'queued' });

    expect(await resolveCheckOf({ name: name, version: '1.1.0', packages: packages }))
      .toEqual({ kind: 'waiting', waitsFor: [awaited] });
  });

  it('gets every check of such a circle through in two rounds', async () =>
  {
    const packages = buildStuckCirclePackages({ kind: 'queued' });

    expect(await playCheckRound(packages)).toEqual({
      'map@1.0.0': { array: '1.0.0' },
      'queue@1.0.0': { pipe: '1.0.0' },
    });
    expect(await playCheckRound(packages)).toEqual({
      'array@1.1.0': { pipe: '1.0.0', queue: '1.0.0' },
      'pipe@1.1.0': { array: '1.0.0', map: '1.0.0' },
    });
    expect(await playCheckRound(packages)).toEqual({});
  });

  it('builds a version above such a circle with the newer version once the circle is through', async () =>
  {
    const packages = buildPackagesAboveStuckCircle();

    expect(await playCheckRound(packages)).toEqual({
      'map@1.1.0': { array: '1.0.0' },
      'queue@1.0.0': { pipe: '1.0.0' },
    });
    expect(await playCheckRound(packages)).toEqual({
      'array@1.1.0': { pipe: '1.0.0', queue: '1.0.0' },
      'pipe@1.1.0': { array: '1.0.0', map: '1.1.0' },
    });
    expect(await playCheckRound(packages)).toEqual({ 'text@1.0.0': { array: '1.0.0', map: '1.1.0' } });
  });

  it('keeps waiting in such a circle while the check of one version runs', async () =>
  {
    const packages = buildStuckCirclePackages(buildRunningCheck({ pipe: '1.0.0' }));

    expect(await resolveCheckOf({ name: 'map', version: '1.0.0', packages: packages })).toEqual({
      kind: 'waiting',
      waitsFor: [{ name: 'array', version: '1.1.0' }, { name: 'queue', version: '1.0.0' }],
    });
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

  it('waits for every version of a long chain of queued checks, and does not give up', async () =>
  {
    const chain = buildQueuedChain(110);

    expect(await resolve({ p000: '^1.0.0' }, buildLoadVersions(chain))).toEqual({
      kind: 'waiting',
      waitsFor: Object.keys(chain).map((name) => ({ name: name, version: '1.0.0' })),
    });
  }, 30_000);

  it('waits for every version of such a chain above a circle where each check awaits another one', async () =>
  {
    const chain = buildQueuedChain(110, { map: '^1.0.0' });
    const packages = { ...chain, ...buildStuckCirclePackages({ kind: 'queued' }) };

    expect(await resolve({ p000: '^1.0.0' }, buildLoadVersions(packages))).toEqual({
      kind: 'waiting',
      waitsFor: [
        { name: 'array', version: '1.1.0' },
        { name: 'map', version: '1.0.0' },
        ...Object.keys(chain).map((name) => ({ name: name, version: '1.0.0' })),
        { name: 'queue', version: '1.0.0' },
      ],
    });
  }, 30_000);

  it('waits for every version of such a chain that a newer version at its end leads back from', async () =>
  {
    const chain = buildQueuedChain(110, { side: '^1.0.0' });
    const packages = {
      ...chain,
      side: [
        buildAccepted('1.0.0'),
        buildVersion('1.1.0', { dependencies: { text: '^1.0.0' }, pendingCheck: { kind: 'queued' } }),
      ],
      text: [buildVersion('1.0.0', { dependencies: { p000: '^1.0.0' }, pendingCheck: { kind: 'queued' } })],
    };

    expect(await resolveCheckOf({ name: 'text', version: '1.0.0', packages: packages })).toEqual({
      kind: 'waiting',
      waitsFor: Object.keys(chain).map((name) => ({ name: name, version: '1.0.0' })),
    });
  }, 30_000);

  it('gives up on packages that contradict each other, and answers no conflict', async () =>
  {
    const packages = Object.entries(buildContradictingDependencies(64)).map(([name, versions]) =>
    {
      const facts = Object.entries(versions).map(([version, dependencies]) =>
      {
        return buildVersion(version, { dependencies: dependencies, acceptedWith: [{}] });
      });

      return [name, facts] as const;
    });
    const loadVersions = buildLoadVersions(Object.fromEntries(packages));

    expect(await resolve(buildContradictingRootRanges(64), loadVersions)).toEqual({ kind: 'gave-up' });
  }, 30_000);

  it('passes on the failure of a read', async () =>
  {
    await expect(resolve({ array: '^1.0.0' }, () => Promise.reject(new Error('The rows cannot be read.'))))
      .rejects.toThrow('The rows cannot be read.');
  });
});

describe('resolvePlatformCheck', () =>
{
  it('answers by the checks of the commit it is given, and by those of no other', async () =>
  {
    const rattle = compilerCommitSchema.parse('a'.repeat(40));
    const otherRattle = compilerCommitSchema.parse('b'.repeat(40));
    const array: VersionFacts = {
      ...buildUnchecked('1.0.0'),
      platformChecks: { [rattle]: { acceptedCombinations: [{}], pendingCheck: null } },
    };

    const resolveWith = (checkedRattle: CompilerCommit): Promise<PlatformCheckResolution> =>
    {
      return resolvePlatformCheck({
        name: packageNameSchema.parse('text'),
        version: versionSchema.parse('1.0.0'),
        dependencies: overridesSchema.parse({ array: '^1.0.0' }),
        rattle: checkedRattle,
        loadVersions: () => Promise.resolve([array]),
      });
    };

    expect(await resolveWith(rattle)).toEqual({ kind: 'resolved', dependencies: { array: '1.0.0' } });
    expect(await resolveWith(otherRattle)).toEqual({ kind: 'waiting', waitsFor: [] });
  });
});
