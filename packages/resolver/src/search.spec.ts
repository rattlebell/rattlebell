import { describe, expect, it, vi } from 'vitest';

import type { Result } from '@rattlebell/contract/errors';
import type { DependencyCombination } from '@rattlebell/contract/platform-checks';

import type {
  DeclaredRequirement,
  RangeRequirement,
  SearchCandidate,
  SearchOutcome,
  SearchOutcomeResolved,
  SearchRejection,
} from './search.ts';

import { overridesSchema } from '@rattlebell/contract/manifest';
import { listPackageEntries, packageNameSchema } from '@rattlebell/contract/names';
import { dependencyCombinationSchema } from '@rattlebell/contract/platform-checks';
import { rangeSchema, versionSchema } from '@rattlebell/contract/versions';

import { buildUnresolvableReason, findContradictedCombinations, searchDependencies } from './search.ts';

const root = { kind: 'root', name: packageNameSchema.parse('project') } as const;

const buildCandidate = (
  version: string,
  dependencies: Record<string, string> = {},
  combinations: Record<string, string>[] | null = null,
): SearchCandidate =>
{
  const parsedCombinations = combinations?.map((combination) => dependencyCombinationSchema.parse(combination));

  return {
    version: {
      version: versionSchema.parse(version),
      dependencies: overridesSchema.parse(dependencies),
    },
    loadCombinations: parsedCombinations === undefined
      ? null
      : vi.fn((): Promise<DependencyCombination[]> => Promise.resolve(parsedCombinations)),
  };
};

const listRequirements = (ranges: Record<string, string>): DeclaredRequirement[] =>
{
  return listPackageEntries(overridesSchema.parse(ranges)).map(([name, range]) =>
  {
    return { name: name, declaredRange: range, requester: root };
  });
};

// Each package lists its candidates in the order the search tries them.
const search = async (
  ranges: Record<string, string>,
  packages: Record<string, SearchCandidate[]>,
): Promise<SearchOutcome<SearchCandidate, never>> =>
{
  const candidatesByName = new Map(Object.entries(packages));

  return await searchDependencies<SearchCandidate, never>({
    fixedNames: new Set([root.name]),
    overrides: {},
    requirements: listRequirements(ranges),
    decidedFirst: new Set(),
    loadCandidates: (name) => Promise.resolve({ success: true, value: candidatesByName.get(name) ?? [] }),
  });
};

const getResolvedOutcome = (outcome: SearchOutcome<SearchCandidate, never>): SearchOutcomeResolved<SearchCandidate> =>
{
  if (outcome.kind !== 'resolved')
  {
    throw new Error(`The search ended as ${outcome.kind}.`);
  }

  return outcome;
};

const getDecidedVersions = (outcome: SearchOutcome<SearchCandidate, never>): Record<string, string> =>
{
  const { decisions } = getResolvedOutcome(outcome);

  return Object.fromEntries([...decisions].map(([name, decision]) => [name, decision.version.version]));
};

const getRejections = (outcome: SearchOutcome<SearchCandidate, never>): Record<string, SearchRejection[]> =>
{
  return Object.fromEntries(getResolvedOutcome(outcome).rejections);
};

describe('searchDependencies', () =>
{
  it('takes of a package below the version a combination names, though its ranges admit a newer one', async () =>
  {
    const outcome = await search({ map: '^1.0.0' }, {
      map: [buildCandidate('1.0.0', { array: '^1.0.0' }, [{ array: '1.0.0' }])],
      array: [buildCandidate('1.1.0'), buildCandidate('1.0.0')],
    });

    expect(getDecidedVersions(outcome)).toEqual({ map: '1.0.0', array: '1.0.0' });
  });

  it('passes over a version with no combination', async () =>
  {
    const outcome = await search({ map: '^1.0.0' }, {
      map: [buildCandidate('1.1.0', {}, []), buildCandidate('1.0.0', {}, [{}])],
    });

    expect(getDecidedVersions(outcome)).toEqual({ map: '1.0.0' });
  });

  it('never joins two versions that were each accepted, though in different combinations', async () =>
  {
    const outcome = await search({ map: '^1.0.0', queue: '^1.0.0' }, {
      map: [
        buildCandidate('1.1.0', { array: '^1.0.0' }, [{ array: '1.1.0' }]),
        buildCandidate('1.0.0', { array: '^1.0.0' }, [{ array: '1.0.0' }]),
      ],
      queue: [buildCandidate('1.0.0', { array: '^1.0.0' }, [{ array: '1.0.0' }])],
      array: [buildCandidate('1.1.0'), buildCandidate('1.0.0')],
    });

    expect(getDecidedVersions(outcome)).toEqual({ map: '1.0.0', queue: '1.0.0', array: '1.0.0' });
  });

  it('jumps back from a combination to the version it contradicts, past a name that takes no part', async () =>
  {
    const map = buildCandidate('1.0.0', { array: '^1.0.0' }, [{ array: '1.0.0' }]);
    const outcome = await search({ array: '^1.0.0', text: '^1.0.0', map: '^1.0.0' }, {
      array: [buildCandidate('1.1.0'), buildCandidate('1.0.0')],
      text: [buildCandidate('1.1.0'), buildCandidate('1.0.0')],
      map: [map],
    });

    expect(getDecidedVersions(outcome)).toEqual({ array: '1.0.0', text: '1.1.0', map: '1.0.0' });
    // Once beside each version of array, and never beside the older version of text.
    expect(map.loadCombinations).toHaveBeenCalledTimes(2);
  });

  it('asks for the combinations of no version it does not try', async () =>
  {
    const older = buildCandidate('1.0.0', {}, [{}]);

    await search({ map: '^1.0.0' }, { map: [buildCandidate('1.1.0', {}, [{}]), older] });

    expect(older.loadCombinations).not.toHaveBeenCalled();
  });

  it.each<{
    title: string;
    ranges: Record<string, string>;
    packages: Record<string, SearchCandidate[]>;
    causes: object[];
  }>([
    {
      title: 'names the version it could not place when each combination contradicts another decision',
      ranges: { array: '=1.0.0', text: '=1.0.0', map: '^1.0.0' },
      packages: {
        array: [buildCandidate('1.1.0'), buildCandidate('1.0.0')],
        text: [buildCandidate('1.1.0'), buildCandidate('1.0.0')],
        map: [
          buildCandidate('1.0.0', { array: '^1.0.0', text: '^1.0.0' }, [
            { array: '1.0.0', text: '1.1.0' },
            { array: '1.1.0', text: '1.0.0' },
          ]),
        ],
      },
      causes: [{
        kind: 'combination-missing',
        missing: {
          kind: 'combination-missing',
          holder: { name: 'map', version: '1.0.0' },
          acceptedWith: [{ text: '1.1.0' }, { array: '1.1.0' }],
        },
        standingRequirements: [
          { name: 'array', range: '=1.0.0', requester: root },
          { name: 'text', range: '=1.0.0', requester: root },
          { name: 'map', range: '^1.0.0', requester: root },
          { name: 'array', range: '^1.0.0', requester: { kind: 'registry', name: 'map', version: '1.0.0' } },
          { name: 'text', range: '^1.0.0', requester: { kind: 'registry', name: 'map', version: '1.0.0' } },
        ],
      }],
    },
    {
      title: 'names a version decided earlier when the one it is about to take leaves it no combination',
      ranges: { map: '^1.0.0' },
      packages: {
        map: [buildCandidate('1.0.0', { array: '^1.0.0' }, [{ array: '1.0.0', glob: '1.0.0' }])],
        array: [buildCandidate('1.1.0', { glob: '^1.0.0' })],
        glob: [buildCandidate('1.0.0')],
      },
      causes: [{
        kind: 'combination-missing',
        missing: { holder: { name: 'map', version: '1.0.0' }, acceptedWith: [{ array: '1.0.0' }] },
        standingRequirements: [
          { name: 'map', range: '^1.0.0', requester: root },
          { name: 'array', range: '^1.0.0', requester: { kind: 'registry', name: 'map', version: '1.0.0' } },
          { name: 'glob', range: '^1.0.0', requester: { kind: 'registry', name: 'array', version: '1.1.0' } },
        ],
      }],
    },
    {
      title: 'joins the causes of every candidate, those of the first one first',
      ranges: { array: '=1.1.0', map: '^1.0.0' },
      packages: {
        array: [buildCandidate('1.1.0')],
        map: [
          buildCandidate('1.1.0', { array: '>=1.0.0' }, [{ array: '1.2.0' }]),
          buildCandidate('1.0.0', { array: '>=1.0.0' }, [{ array: '1.0.0' }]),
        ],
      },
      causes: [
        { missing: { holder: { name: 'map', version: '1.1.0' }, acceptedWith: [{ array: '1.2.0' }] } },
        { missing: { holder: { name: 'map', version: '1.0.0' }, acceptedWith: [{ array: '1.0.0' }] } },
      ],
    },
    {
      title: 'names a cause that several candidates meet once',
      ranges: { map: '^1.0.0' },
      packages: {
        map: [buildCandidate('1.0.0', { array: '^1.0.0' }, [{ array: '1.0.0' }])],
        array: [buildCandidate('1.2.0'), buildCandidate('1.1.0')],
      },
      causes: [{ kind: 'combination-missing', missing: { holder: { name: 'map', version: '1.0.0' } } }],
    },
    {
      title: 'names a version once per set of names it fell by, each with the ranges of its branch',
      ranges: { map: '^1.0.0' },
      packages: {
        map: [buildCandidate('1.0.0', { array: '^1.0.0' }, [{ array: '1.0.0', text: '1.0.0' }])],
        array: [buildCandidate('1.2.0'), buildCandidate('1.1.0'), buildCandidate('1.0.0', { text: '^1.1.0' })],
        text: [buildCandidate('1.1.0')],
      },
      causes: [
        {
          missing: { holder: { name: 'map', version: '1.0.0' }, acceptedWith: [{ array: '1.0.0' }] },
          standingRequirements: [{ name: 'map' }, { name: 'array' }],
        },
        {
          missing: { holder: { name: 'map', version: '1.0.0' }, acceptedWith: [{ text: '1.0.0' }] },
          standingRequirements: [{ name: 'map' }, { name: 'array' }, { name: 'text', range: '^1.1.0' }],
        },
      ],
    },
    {
      title: 'names a package without a version again for a range that no cause before it carries',
      ranges: { array: '^1.0.0', map: '^1.0.0', text: '^1.0.0' },
      packages: {
        array: [buildCandidate('1.1.0'), buildCandidate('1.0.0')],
        map: [buildCandidate('1.0.0', { array: '<1.1.0' })],
        text: [buildCandidate('1.0.0', { array: '>=1.1.0' })],
      },
      causes: [
        { kind: 'version-missing', name: 'array', requirements: [{ range: '^1.0.0' }, { range: '<1.1.0' }] },
        {
          kind: 'version-missing',
          name: 'array',
          requirements: [{ range: '^1.0.0' }, { range: '<1.1.0' }, { range: '>=1.1.0' }],
        },
      ],
    },
    {
      title: 'names a package without a version once when a further cause brings no new range',
      ranges: { array: '^1.0.0', map: '^1.0.0' },
      packages: {
        array: [buildCandidate('1.1.0'), buildCandidate('1.0.0')],
        map: [buildCandidate('1.0.0', { array: '^2.0.0' })],
      },
      causes: [{ kind: 'version-missing', name: 'array', requirements: [{ range: '^1.0.0' }, { range: '^2.0.0' }] }],
    },
    {
      title: 'passes the causes on unchanged when the search jumps back past a name',
      ranges: { array: '=1.1.0', text: '^1.0.0', map: '^1.0.0' },
      packages: {
        array: [buildCandidate('1.1.0')],
        // Falls by itself, so its cause would show if the jump back joined it.
        text: [buildCandidate('1.1.0', {}, []), buildCandidate('1.0.0')],
        map: [buildCandidate('1.0.0', { array: '^1.0.0' }, [{ array: '1.0.0' }])],
      },
      causes: [{ kind: 'combination-missing', missing: { holder: { name: 'map', version: '1.0.0' } } }],
    },
  ])('answers a conflict that $title', async ({ ranges, packages, causes }) =>
  {
    expect(await search(ranges, packages)).toMatchObject({ kind: 'conflict', causes: causes });
  });

  it.each<{
    title: string;
    ranges: Record<string, string>;
    packages: Record<string, SearchCandidate[]>;
    rejections: Record<string, object[]>;
  }>([
    {
      title: 'which versions fell before the one it took, and by which combination',
      ranges: { array: '=1.1.0', map: '^1.0.0' },
      packages: {
        array: [buildCandidate('1.1.0')],
        map: [
          buildCandidate('1.2.0', { array: '^1.0.0' }, [{ array: '1.2.0' }]),
          buildCandidate('1.1.0', { array: '^1.0.0' }, [{ array: '1.0.0' }]),
          buildCandidate('1.0.0', { array: '^1.0.0' }, [{ array: '1.1.0' }]),
        ],
      },
      rejections: {
        map: [
          {
            version: '1.2.0',
            causes: [{ kind: 'combination-missing', missing: { acceptedWith: [{ array: '1.2.0' }] } }],
          },
          {
            version: '1.1.0',
            causes: [{ kind: 'combination-missing', missing: { acceptedWith: [{ array: '1.0.0' }] } }],
          },
        ],
      },
    },
    {
      title: 'which version fell by a range',
      ranges: { array: '^1.0.0', map: '^1.0.0' },
      packages: {
        array: [buildCandidate('1.0.0')],
        map: [buildCandidate('1.1.0', { array: '^2.0.0' }), buildCandidate('1.0.0')],
      },
      rejections: {
        map: [{
          version: '1.1.0',
          causes: [{
            kind: 'version-missing',
            name: 'array',
            requirements: [{ range: '^1.0.0' }, { range: '^2.0.0' }],
          }],
        }],
      },
    },
    {
      title: 'no rejection of a graph its first candidates give',
      ranges: { map: '^1.0.0' },
      packages: {
        map: [buildCandidate('1.1.0', { array: '^1.0.0' }), buildCandidate('1.0.0')],
        array: [buildCandidate('1.1.0'), buildCandidate('1.0.0')],
      },
      rejections: {},
    },
  ])('tells $title', async ({ ranges, packages, rejections }) =>
  {
    const actual = getRejections(await search(ranges, packages));

    // toMatchObject lets a name pass that the case does not list.
    expect(Object.keys(actual)).toEqual(Object.keys(rejections));
    expect(actual).toMatchObject(rejections);
  });

  it('keeps no rejection of a branch it jumped back over', async () =>
  {
    const outcome = await search({ array: '^1.0.0', text: '^1.0.0', map: '^1.0.0' }, {
      array: [buildCandidate('1.1.0'), buildCandidate('1.0.0')],
      // The newer version falls beside array 1.1.0 alone.
      text: [buildCandidate('1.1.0', {}, [{ array: '1.0.0' }]), buildCandidate('1.0.0')],
      map: [buildCandidate('1.0.0', { array: '^1.0.0' }, [{ array: '1.0.0' }])],
    });
    const rejections = getRejections(outcome);

    expect(getDecidedVersions(outcome)).toEqual({ array: '1.0.0', text: '1.1.0', map: '1.0.0' });
    expect(Object.keys(rejections)).toEqual(['array']);
    expect(rejections).toMatchObject({
      array: [{ version: '1.1.0', causes: [{ kind: 'combination-missing', missing: { holder: { name: 'map' } } }] }],
    });
  });

  it('refuses a requirement on a fixed name before it loads a package', async () =>
  {
    const loadCandidates = vi.fn((): Promise<Result<SearchCandidate[], never>> =>
    {
      return Promise.resolve({ success: true, value: [] });
    });
    const outcome = await searchDependencies<SearchCandidate, never>({
      fixedNames: new Set([root.name]),
      overrides: {},
      requirements: listRequirements({ array: '^1.0.0', project: '^1.0.0' }),
      decidedFirst: new Set(),
      loadCandidates: loadCandidates,
    });

    expect(outcome).toMatchObject({
      kind: 'conflict',
      causes: [{ kind: 'name-taken', requirement: { name: 'project' } }],
    });
    expect(loadCandidates).not.toHaveBeenCalled();
  });
});

describe('findContradictedCombinations', () =>
{
  const graph = new Map([
    [packageNameSchema.parse('text'), { version: { version: versionSchema.parse('1.0.0') } }],
    [packageNameSchema.parse('array'), { version: { version: versionSchema.parse('1.1.0') } }],
    [packageNameSchema.parse('constructor'), { version: { version: versionSchema.parse('2.0.0') } }],
    [packageNameSchema.parse('local'), { version: { version: null } }],
  ]);

  // The cuts stand as entries, because their order counts.
  it.each<{ reading: string; combinations: Record<string, string>[]; cuts: [string, string][][] | null; }>([
    {
      reading: 'null once one of several combinations agrees',
      combinations: [{ array: '1.0.0' }, { array: '1.1.0', text: '1.0.0' }],
      cuts: null,
    },
    {
      reading: 'null for a combination that differs in no name of the graph',
      combinations: [{ array: '1.1.0', queue: '1.0.0' }],
      cuts: null,
    },
    { reading: 'null for an empty combination', combinations: [{}], cuts: null },
    {
      reading: 'the contradicted versions alone, in the order of the graph',
      combinations: [{ queue: '1.0.0', constructor: '2.0.0', array: '1.0.0', text: '1.1.0' }],
      cuts: [[['text', '1.1.0'], ['array', '1.0.0']]],
    },
    {
      reading: 'one cut for two combinations that fall by the same versions',
      combinations: [{ array: '1.0.0', queue: '1.0.0' }, { queue: '1.1.0', array: '1.0.0' }],
      cuts: [[['array', '1.0.0']]],
    },
    {
      reading: 'two cuts for two combinations that fall by different names, in the order of the list',
      combinations: [{ array: '1.0.0' }, { text: '1.1.0' }],
      cuts: [[['array', '1.0.0']], [['text', '1.1.0']]],
    },
    {
      reading: 'a name the graph takes from no version of the registry',
      combinations: [{ local: '1.0.0' }],
      cuts: [[['local', '1.0.0']]],
    },
    {
      reading: 'a package named like a member of every object',
      combinations: [{ constructor: '1.0.0' }],
      cuts: [[['constructor', '1.0.0']]],
    },
    { reading: 'a contradiction without a cut for no combination', combinations: [], cuts: [] },
  ])('answers $reading', ({ combinations, cuts }) =>
  {
    const parsed = combinations.map((combination) => dependencyCombinationSchema.parse(combination));
    const contradicted = findContradictedCombinations(parsed, graph);

    expect(contradicted?.map((combination) => listPackageEntries(combination)) ?? null).toEqual(cuts);
  });
});

describe('buildUnresolvableReason', () =>
{
  const published = ['1.0.0', '1.1.0', '2.0.0'].map((version) => ({ version: versionSchema.parse(version) }));
  const buildRequirement = (range: string): RangeRequirement =>
  {
    return {
      name: packageNameSchema.parse('array'),
      range: rangeSchema.parse(range),
      overriddenRange: null,
      requester: root,
    };
  };

  it.each<{ reason: string; ranges: string[]; refusedVersions: string[]; expected: object; }>([
    {
      reason: 'a range no version satisfies',
      ranges: ['^3.0.0', '^1.0.0'],
      refusedVersions: ['1.0.0', '1.1.0'],
      expected: { kind: 'unsatisfied', requirement: { range: '^3.0.0' } },
    },
    {
      reason: 'the refusal of every version of one range',
      ranges: ['>=1.0.0', '^1.0.0'],
      refusedVersions: ['1.0.0', '1.1.0'],
      expected: { kind: 'refused', refusal: ['1.0.0', '1.1.0'] },
    },
    {
      reason: 'the refusal of what all ranges leave together',
      ranges: ['>=1.1.0', '<2.0.0'],
      refusedVersions: ['1.1.0'],
      expected: { kind: 'refused', refusal: ['1.1.0'] },
    },
    {
      reason: 'a conflict where the ranges leave nothing',
      ranges: ['>=2.0.0', '<2.0.0'],
      refusedVersions: [],
      expected: { kind: 'conflict' },
    },
    {
      reason: 'the versions all ranges leave where the rule could take one of them',
      ranges: ['>=1.0.0', '>=1.1.0'],
      refusedVersions: ['1.1.0'],
      expected: { kind: 'unrefused', matching: [{ version: '1.1.0' }, { version: '2.0.0' }] },
    },
  ])('names $reason', ({ ranges, refusedVersions, expected }) =>
  {
    const reason = buildUnresolvableReason({
      published: published,
      requirements: ranges.map(buildRequirement),
      findRefusal: (candidates) =>
      {
        const versions = candidates.map((candidate): string => candidate.version);

        return versions.every((version) => refusedVersions.includes(version)) ? versions : null;
      },
    });

    expect(reason).toMatchObject(expected);
  });
});
