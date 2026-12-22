import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { IndexVersion } from './index-document.ts';

import {
  findNewestResolvableVersion,
  getVersionPlatformState,
  indexDocumentSchema,
  indexVersionSchema,
  isVersionResolvable,
  listAcceptedCombinations,
} from './index-document.ts';
import { rattleRevisionSchema } from './toolchains.ts';
import { versionSchema } from './versions.ts';

type VersionEntry = Pick<IndexVersion, 'version' | 'state' | 'yank'> & { label: string; };

const yank = { message: 'Corrupts the cache on Windows; use 1.2.4.', yankedAt: '2026-12-01T00:00:00.000Z' };

const buildVersionEntry = (version: string, state: IndexVersion['state'], isYanked = false): VersionEntry =>
{
  return {
    version: versionSchema.parse(version),
    state: state,
    yank: isYanked ? yank : null,
    label: `${version} ${state}${isYanked ? ' yanked' : ''}`,
  };
};

describe('isVersionResolvable', () =>
{
  it('admits a published version that is not yanked', () =>
  {
    expect(isVersionResolvable(buildVersionEntry('1.0.0', 'published'))).toBe(true);
  });

  it('refuses a yanked version and an unpublished one', () =>
  {
    expect(isVersionResolvable(buildVersionEntry('1.0.0', 'published', true))).toBe(false);
    expect(isVersionResolvable(buildVersionEntry('1.0.0', 'unpublished'))).toBe(false);
  });
});

describe('findNewestResolvableVersion', () =>
{
  it('picks the newest resolvable version over a newer yanked or unpublished one, and answers the entry itself', () =>
  {
    const newestResolvable = buildVersionEntry('1.2.0', 'published');
    const versions = [
      buildVersionEntry('1.0.0', 'published'),
      buildVersionEntry('1.3.0', 'unpublished'),
      buildVersionEntry('1.4.0', 'published', true),
      newestResolvable,
    ];

    expect(findNewestResolvableVersion(versions)).toBe(newestResolvable);
  });

  it('orders by semver precedence, 1.10.0 after 1.9.0', () =>
  {
    const versions = ['1.9.0', '1.10.0', '0.2.0'].map((version) => buildVersionEntry(version, 'published'));

    expect(findNewestResolvableVersion(versions)?.version).toBe('1.10.0');
  });

  it.each([
    [[]],
    [[buildVersionEntry('1.0.0', 'unpublished')]],
    [[buildVersionEntry('1.0.0', 'published', true), buildVersionEntry('2.0.0', 'unpublished')]],
  ])('answers null when no version is published and not yanked: %j', (versions) =>
  {
    expect(findNewestResolvableVersion(versions)).toBeNull();
  });
});

describe('indexDocumentSchema', () =>
{
  const versionWithoutChecks = {
    version: '1.0.0',
    state: 'published',
    integrity: `sha256-${'A'.repeat(43)}=`,
    sizeBytes: 100,
    publishedAt: '2026-01-01T00:00:00.000Z',
    dependencies: {},
    description: 'Paths of files.',
    license: 'MIT',
    targets: [],
    proof: null,
    repository: null,
    keywords: [],
    yank: yank,
    publisher: null,
    trustedPublisher: null,
  };
  const version = {
    ...versionWithoutChecks,
    platformChecks: [{ rattle: '0123456789abcdef0123456789abcdef01234567', state: 'accepted' }],
  };

  it('keeps the yank of a version and its null, its platform checks, and whether the platform checks the package', () =>
  {
    const document = {
      name: 'file_path',
      owner: 'acme',
      versions: [version, { ...version, version: '1.1.0', yank: null }],
      isCheckedByPlatform: true,
    };

    expect(indexDocumentSchema.parse(document)).toEqual(document);
  });

  it('reads a document of a registry that lists no platform checks yet as one the platform does not check', () =>
  {
    const parsed = indexDocumentSchema.parse({ name: 'file_path', owner: 'acme', versions: [versionWithoutChecks] });

    expect(parsed.versions[0]?.platformChecks).toEqual([]);
    expect(parsed.isCheckedByPlatform).toBe(false);
  });

  it('writes accepted combinations a released bell reads past', () =>
  {
    // The entry of a check as bell 0.2.1 and 0.3.0 hold it: a frozen copy, never to follow the schema of today.
    const releasedPlatformCheckSchema = z.object({
      rattle: rattleRevisionSchema,
      state: z.enum(['pending', 'accepted', 'refused', 'undecided']),
    });
    const releasedDocumentSchema = indexDocumentSchema.extend({
      versions: z.array(indexVersionSchema.extend({
        platformChecks: z.array(releasedPlatformCheckSchema).default([]),
      })),
    });
    const document = { name: 'file_path', owner: 'acme', versions: [version], isCheckedByPlatform: true };
    const acceptedCheck = version.platformChecks[0];
    const documentWithCombinations = {
      ...document,
      versions: [{
        ...version,
        platformChecks: [{ ...acceptedCheck, acceptedCombinations: [{ glob: '1.0.0' }, { glob: '1.1.0' }] }],
      }],
    };

    expect(indexDocumentSchema.parse(documentWithCombinations)).toEqual(documentWithCombinations);
    expect(releasedDocumentSchema.parse(documentWithCombinations)).toEqual(document);
  });
});

describe('getVersionPlatformState', () =>
{
  const rattle = rattleRevisionSchema.parse('0123456789abcdef0123456789abcdef01234567');

  it('reads every version of a package the registry does not check as not-checked, whatever its checks say', () =>
  {
    const notChecked = { isCheckedByPlatform: false };

    expect(getVersionPlatformState(notChecked, { platformChecks: [{ rattle: rattle, state: 'accepted' }] }))
      .toBe('not-checked');
    expect(getVersionPlatformState(notChecked, { platformChecks: [] })).toBe('not-checked');
  });

  it('reads the checks of a version of a checked package by the rule of the contract, no check as pending', () =>
  {
    const checked = { isCheckedByPlatform: true };

    expect(getVersionPlatformState(checked, { platformChecks: [] })).toBe('pending');
    expect(getVersionPlatformState(checked, { platformChecks: [{ rattle: rattle, state: 'accepted' }] }))
      .toBe('accepted');
  });
});

describe('listAcceptedCombinations', () =>
{
  const newerRattle = 'fedcba9876543210fedcba9876543210fedcba98';
  const olderRattle = '0123456789abcdef0123456789abcdef01234567';
  const older = { glob: '1.0.0' };
  const newer = { glob: '1.1.0' };

  it.each<{ reading: string; dependencies: object; platformChecks: object[]; expected: object[]; }>([
    {
      reading: 'the empty combination of a version that declares no dependency',
      dependencies: {},
      platformChecks: [{ rattle: olderRattle, state: 'accepted' }],
      expected: [{}],
    },
    {
      reading: 'every combination of one accepted entry',
      dependencies: { glob: '^1.0.0' },
      platformChecks: [{ rattle: olderRattle, state: 'accepted', acceptedCombinations: [newer, older] }],
      expected: [newer, older],
    },
    {
      reading: 'the combinations of two toolchains, in the order of the entries',
      dependencies: { glob: '^1.0.0' },
      platformChecks: [
        { rattle: newerRattle, state: 'accepted', acceptedCombinations: [newer] },
        { rattle: olderRattle, state: 'accepted', acceptedCombinations: [older] },
      ],
      expected: [newer, older],
    },
    {
      reading: 'those of an accepted entry behind a pending one',
      dependencies: { glob: '^1.0.0' },
      platformChecks: [
        { rattle: newerRattle, state: 'pending' },
        { rattle: olderRattle, state: 'accepted', acceptedCombinations: [older] },
      ],
      expected: [older],
    },
    {
      reading: 'none where an accepted version with dependencies lacks the field',
      dependencies: { glob: '^1.0.0' },
      platformChecks: [{ rattle: olderRattle, state: 'accepted' }],
      expected: [],
    },
    {
      reading: 'those of an accepted entry beside a refused one',
      dependencies: { glob: '^1.0.0' },
      platformChecks: [
        { rattle: newerRattle, state: 'refused' },
        { rattle: olderRattle, state: 'accepted', acceptedCombinations: [older] },
      ],
      expected: [older],
    },
  ])('lists $reading', ({ dependencies, platformChecks, expected }) =>
  {
    const version = indexVersionSchema.pick({ dependencies: true, platformChecks: true }).parse({
      dependencies: dependencies,
      platformChecks: platformChecks,
    });

    expect(listAcceptedCombinations(version)).toEqual(expected);
  });
});
