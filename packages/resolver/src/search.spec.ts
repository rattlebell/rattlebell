import { describe, expect, it, vi } from 'vitest';

import type { Result } from '@rattlebell/contract/errors';
import type { DependencyCombination } from '@rattlebell/contract/platform-checks';

import type { DeclaredRequirement, RangeRequirement, SearchCandidate, SearchOutcome } from './search.ts';

import { overridesSchema } from '@rattlebell/contract/manifest';
import { listPackageEntries, packageNameSchema } from '@rattlebell/contract/names';
import { dependencyCombinationSchema } from '@rattlebell/contract/platform-checks';
import { rangeSchema, versionSchema } from '@rattlebell/contract/versions';

import { buildUnresolvableReason, findContradictingName, searchDependencies } from './search.ts';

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

const getDecidedVersions = (outcome: SearchOutcome<SearchCandidate, never>): Record<string, string> =>
{
  if (outcome.kind !== 'resolved')
  {
    throw new Error(`The search ended as ${outcome.kind}.`);
  }

  return Object.fromEntries([...outcome.decisions].map(([name, decision]) => [name, decision.version.version]));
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

  it('names the version it could not place when each combination contradicts another decision', async () =>
  {
    const outcome = await search({ array: '=1.0.0', text: '=1.0.0', map: '^1.0.0' }, {
      array: [buildCandidate('1.1.0'), buildCandidate('1.0.0')],
      text: [buildCandidate('1.1.0'), buildCandidate('1.0.0')],
      map: [
        buildCandidate('1.0.0', { array: '^1.0.0', text: '^1.0.0' }, [
          { array: '1.0.0', text: '1.1.0' },
          { array: '1.1.0', text: '1.0.0' },
        ]),
      ],
    });

    expect(outcome).toMatchObject({
      kind: 'conflict',
      cause: { kind: 'version-missing', name: 'map', requirements: [{ name: 'map', range: '^1.0.0' }] },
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
      cause: { kind: 'name-taken', requirement: { name: 'project' } },
    });
    expect(loadCandidates).not.toHaveBeenCalled();
  });
});

describe('findContradictingName', () =>
{
  const decisions = new Map([
    [packageNameSchema.parse('text'), buildCandidate('1.0.0')],
    [packageNameSchema.parse('array'), buildCandidate('1.1.0')],
    [packageNameSchema.parse('constructor'), buildCandidate('2.0.0')],
  ]);

  it.each([
    ['the first in the order of the decisions', { array: '1.0.0', text: '1.1.0' }, 'text'],
    ['none for a combination that agrees where both name a version', { array: '1.1.0', queue: '1.0.0' }, null],
    ['none for an empty combination', {}, null],
    ['a package named like a member of every object', { constructor: '1.0.0' }, 'constructor'],
  ])('names %s', (_, combination, name) =>
  {
    expect(findContradictingName(dependencyCombinationSchema.parse(combination), decisions)).toBe(name);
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
