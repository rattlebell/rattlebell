import { describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { IndexDocument, IndexVersion, VersionYank } from '@rattlebell/contract/index-document';
import type { LockedPackage, Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { PlatformCheckState } from '@rattlebell/contract/platform-checks';

import type { CandidateRefusal, LoadDocument, LocalPackage, PassedOverPackage, Resolution } from './resolve.ts';

import { lockfileSchema } from '@rattlebell/contract/lockfile';
import { manifestSchema } from '@rattlebell/contract/manifest';
import { packageNameSchema } from '@rattlebell/contract/names';

import { buildSpecIndexDocumentFromVersions, buildSpecIndexVersion } from '../testing/index-versions.ts';
import { formatCandidateRefusal, resolveDependencies } from './resolve.ts';

const NOW = new Date('2026-06-01T00:00:00.000Z');
const OLD_HOURS_AGO = 1000;
const HOUR_MS = 3_600_000;

type VersionFixture = {
  version: string;
  hoursAgo?: number;
  state?: 'published' | 'unpublished';
  dependencies?: Record<string, string>;
  yank?: VersionYank;
  // Accepted when left out; null for a version without a check, which a checked document reads as pending.
  platform?: PlatformCheckState | null;
};

type ManifestFixture = {
  name?: string;
  dependencies?: Record<string, string | { path: string; }>;
  unsafeDependencies?: Record<string, string>;
  minimumReleaseAgeHours?: number;
  minimumReleaseAgeExclude?: string[];
  overrides?: Record<string, string>;
};

type Registry = {
  loadDocument: LoadDocument;
  loadedNames: string[];
};

// A valid SHA-256 in base64 that differs for each name, version, and salt.
const buildIntegrity = (name: string, version: string, salt = ''): string =>
{
  const body = `${name}${version}${salt}`.replaceAll(/[^A-Za-z0-9]/gu, 'x').padEnd(43, 'A').slice(0, 43);

  return `sha256-${body}=`;
};

const buildIndexVersions = (name: string, versions: VersionFixture[]): IndexVersion[] =>
{
  return versions.map((fixture) =>
  {
    const versionParams: Parameters<typeof buildSpecIndexVersion>[0] = {
      name: name,
      version: fixture.version,
      integrity: buildIntegrity(name, fixture.version),
      publishedAt: new Date(NOW.getTime() - (fixture.hoursAgo ?? OLD_HOURS_AGO) * HOUR_MS).toISOString(),
      state: fixture.state ?? 'published',
      dependencies: fixture.dependencies ?? {},
      yank: fixture.yank ?? null,
    };

    if (fixture.platform !== undefined)
    {
      versionParams.platform = fixture.platform;
    }

    return buildSpecIndexVersion(versionParams);
  });
};

// A document of a package the platform checks.
const buildIndexDocument = (name: string, versions: VersionFixture[]): IndexDocument =>
{
  return buildSpecIndexDocumentFromVersions({ name: name, versions: buildIndexVersions(name, versions) });
};

// A document of a package its registry does not check, so each version reads as not-checked, whatever its checks.
const buildNotCheckedIndexDocument = (name: string, versions: VersionFixture[]): IndexDocument =>
{
  return buildSpecIndexDocumentFromVersions({
    name: name,
    versions: buildIndexVersions(name, versions),
    isCheckedByPlatform: false,
  });
};

const buildManifest = (fixture: ManifestFixture): Manifest =>
{
  return manifestSchema.parse({
    name: fixture.name ?? 'app',
    version: '0.1.0',
    description: 'A project.',
    license: 'MIT',
    dependencies: fixture.dependencies ?? {},
    unsafeDependencies: fixture.unsafeDependencies,
    minimumReleaseAgeHours: fixture.minimumReleaseAgeHours,
    minimumReleaseAgeExclude: fixture.minimumReleaseAgeExclude,
    overrides: fixture.overrides,
  });
};

const buildLocals = (locals: Record<string, LocalPackage>): Record<PackageName, LocalPackage> =>
{
  return Object.fromEntries(Object.entries(locals).map(([name, local]) => [packageNameSchema.parse(name), local]));
};

const buildLockfile = (packages: Record<string, { version: string; integrity?: string; }>): Lockfile =>
{
  return lockfileSchema.parse({
    formatVersion: 1,
    packages: Object.fromEntries(
      Object.entries(packages).map(([name, locked]) =>
      {
        return [name, {
          source: 'registry',
          version: locked.version,
          integrity: locked.integrity ?? buildIntegrity(name, locked.version),
          dependencies: [],
        }];
      }),
    ),
  });
};

const notFoundError: BellError = {
  code: 'not-found',
  message: 'The package does not exist.',
  fix: 'Check the name with bell search.',
};

const buildRegistry = (documents: IndexDocument[]): Registry =>
{
  const loadedNames: string[] = [];

  return {
    loadDocument: (name) =>
    {
      loadedNames.push(name);
      const document = documents.find((candidate) => candidate.name === name);
      const result: BellResult<IndexDocument> = document === undefined
        ? { success: false, error: notFoundError }
        : { success: true, value: document };

      return Promise.resolve(result);
    },
    loadedNames: loadedNames,
  };
};

const resolveWith = (params: {
  root: Manifest;
  documents: IndexDocument[];
  locals?: Record<string, LocalPackage>;
  locked?: Lockfile;
  released?: string[];
}): Promise<BellResult<Resolution>> =>
{
  return resolveDependencies({
    root: params.root,
    locals: buildLocals(params.locals ?? {}),
    loadDocument: buildRegistry(params.documents).loadDocument,
    now: NOW,
    locked: params.locked ?? null,
    released: new Set((params.released ?? []).map((name) => packageNameSchema.parse(name))),
  });
};

const expectResolved = (result: BellResult<Resolution>): Resolution =>
{
  if (!result.success)
  {
    throw new Error(`Expected a resolution, got ${result.error.code}: ${result.error.message}`);
  }

  return result.value;
};

const expectResolution = (result: BellResult<Resolution>): Lockfile =>
{
  return expectResolved(result).lockfile;
};

const expectPassedOver = (result: BellResult<Resolution>): PassedOverPackage[] =>
{
  return expectResolved(result).passedOver;
};

const findResolvedPackage = (result: BellResult<Resolution>, name: string): LockedPackage | undefined =>
{
  return expectResolution(result).packages[packageNameSchema.parse(name)];
};

const expectError = (result: BellResult<Resolution>): BellError =>
{
  if (result.success)
  {
    throw new Error(`Expected an error, got ${JSON.stringify(result.value)}`);
  }

  return result.error;
};

const filePathDocument = buildIndexDocument('file_path', [
  { version: '1.0.0' },
  { version: '1.2.0', dependencies: { text_utils: '^2.0.0' } },
  { version: '2.0.0' },
]);

const cacheYank: VersionYank = {
  message: 'Corrupts the cache; take 1.2.1.',
  yankedAt: '2026-05-20T00:00:00.000Z',
};

const textUtilsDocument = buildIndexDocument('text_utils', [
  { version: '2.0.0' },
  { version: '2.1.0' },
  { version: '3.0.0' },
]);

describe('resolveDependencies', () =>
{
  it('resolves a range to the newest satisfying published version, with its integrity and dependency names', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
      documents: [filePathDocument, textUtilsDocument],
    });

    expect(expectResolution(result)).toEqual({
      formatVersion: 1,
      packages: {
        file_path: {
          source: 'registry',
          version: '1.2.0',
          integrity: buildIntegrity('file_path', '1.2.0'),
          dependencies: ['text_utils'],
        },
        text_utils: {
          source: 'registry',
          version: '2.1.0',
          integrity: buildIntegrity('text_utils', '2.1.0'),
          dependencies: [],
        },
      },
    });
  });

  it('joins a transitive dependency with the version its range picks', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '1.2.0' } }),
      documents: [filePathDocument, textUtilsDocument],
    });

    expect(findResolvedPackage(result, 'text_utils')).toMatchObject({ source: 'registry', version: '2.1.0' });
  });

  it('skips an unpublished version even when it is the newest match', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
      documents: [
        buildIndexDocument('file_path', [{ version: '1.0.0' }, { version: '1.3.0', state: 'unpublished' }]),
      ],
    });

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: '1.0.0' });
  });

  it('skips a version younger than the minimum release age and picks an older match', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
      documents: [buildIndexDocument('file_path', [{ version: '1.0.0' }, { version: '1.3.0', hoursAgo: 71 }])],
    });

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: '1.0.0' });
  });

  it('picks the newest match however young with a minimum release age of 0', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^1.0.0' }, minimumReleaseAgeHours: 0 }),
      documents: [buildIndexDocument('file_path', [{ version: '1.0.0' }, { version: '1.3.0', hoursAgo: 0 }])],
    });

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: '1.3.0' });
  });

  it.each([
    { exclusion: 'file_path', name: 'file_path' },
    { exclusion: 'acme__*', name: 'acme__file_path' },
  ])('admits a young version of $name excluded by $exclusion', async (example) =>
  {
    const result = await resolveWith({
      root: buildManifest({
        dependencies: { [example.name]: '^1.0.0' },
        minimumReleaseAgeExclude: [example.exclusion],
      }),
      documents: [buildIndexDocument(example.name, [{ version: '1.0.0' }, { version: '1.3.0', hoursAgo: 1 }])],
    });

    expect(findResolvedPackage(result, example.name)).toMatchObject({ version: '1.3.0' });
  });

  it('unifies two ranges on one name to the newest version satisfying both', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { alpha: '^1.0.0', beta: '^1.0.0' } }),
      documents: [
        buildIndexDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '>=1.1.0' } }]),
        buildIndexDocument('beta', [{ version: '1.0.0', dependencies: { gamma: '<1.3.0' } }]),
        buildIndexDocument('gamma', [
          { version: '1.0.0' },
          { version: '1.1.0' },
          { version: '1.2.0' },
          { version: '1.3.0' },
        ]),
      ],
    });

    expect(findResolvedPackage(result, 'gamma')).toMatchObject({ version: '1.2.0' });
  });

  it('moves an earlier name to an older version when a later range rules out its pick, loading each name once', async () =>
  {
    const registry = buildRegistry([
      buildIndexDocument('alpha', [{ version: '1.0.0' }, { version: '1.2.0' }, { version: '1.3.0' }]),
      buildIndexDocument('beta', [{ version: '1.0.0', dependencies: { alpha: '<1.3.0' } }]),
    ]);

    const result = await resolveDependencies({
      root: buildManifest({ dependencies: { alpha: '^1.0.0', beta: '^1.0.0' } }),
      locals: {},
      loadDocument: registry.loadDocument,
      now: NOW,
      locked: null,
      released: new Set(),
    });

    expect(findResolvedPackage(result, 'alpha')).toMatchObject({ version: '1.2.0' });
    expect(registry.loadedNames.toSorted()).toEqual(['alpha', 'beta']);
  });

  it('backtracks past a newest version whose own dependency cannot resolve', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
      documents: [
        buildIndexDocument('file_path', [
          { version: '1.0.0', dependencies: { text_utils: '^2.0.0' } },
          { version: '1.2.0', dependencies: { text_utils: '^9.0.0' } },
        ]),
        textUtilsDocument,
      ],
    });

    expect(expectResolution(result).packages).toMatchObject({
      file_path: { version: '1.0.0' },
      text_utils: { version: '2.1.0' },
    });
  });

  it('gives the same resolution whatever the order of the dependencies in the manifest', async () =>
  {
    const documents = [filePathDocument, textUtilsDocument];
    const forward = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^1.0.0', text_utils: '^2.0.0' } }),
      documents: documents,
    });
    const backward = await resolveWith({
      root: buildManifest({ dependencies: { text_utils: '^2.0.0', file_path: '^1.0.0' } }),
      documents: documents,
    });

    expect(JSON.stringify(expectResolution(backward))).toBe(JSON.stringify(expectResolution(forward)));
  });

  it('answers version-unsatisfied when no published version satisfies the range', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^3.0.0' } }),
        documents: [filePathDocument],
      }),
    );

    expect(error.code).toBe('version-unsatisfied');
    expect(error.message).toContain('file_path');
    expect(error.message).toContain('^3.0.0');
    expect(error.message).toContain('the project app');
  });

  it('answers version-unsatisfied for a range that only an unpublished version satisfies', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.3.0' } }),
        documents: [
          buildIndexDocument('file_path', [{ version: '1.0.0' }, { version: '1.3.0', state: 'unpublished' }]),
        ],
      }),
    );

    expect(error.code).toBe('version-unsatisfied');
  });

  it('answers release-age-unmet when only too young versions satisfy, and the fix names the exclusion', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { acme__file_path: '^1.0.0' } }),
        documents: [buildIndexDocument('acme__file_path', [{ version: '1.0.0', hoursAgo: 10 }])],
      }),
    );

    expect(error.code).toBe('release-age-unmet');
    expect(error.message).toContain('@acme/file_path');
    expect(error.message).toContain('^1.0.0');
    expect(error.message).toContain('72 hours');
    expect(error.message).toContain('2026-06-03T14:00:00.000Z');
    expect(error.fix).toContain('"acme__file_path" or "acme__*"');
    expect(error.fix).toContain('minimumReleaseAgeExclude');
  });

  it('answers resolution-conflict for two ranges on one name without a common version, naming both requesters', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { alpha: '^1.0.0', beta: '^1.0.0' } }),
        documents: [
          buildIndexDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '^1.0.0' } }]),
          buildIndexDocument('beta', [{ version: '1.0.0', dependencies: { gamma: '^2.0.0' } }]),
          buildIndexDocument('gamma', [{ version: '1.0.0' }, { version: '2.0.0' }]),
        ],
      }),
    );

    expect(error.code).toBe('resolution-conflict');
    expect(error.message).toContain('gamma');
    expect(error.message).toContain('^1.0.0 from alpha 1.0.0');
    expect(error.message).toContain('^2.0.0 from beta 1.0.0');
    expect(error.fix).toBe(
      'Change the ranges on gamma so that one published version satisfies all of them, depend on other versions of the packages that ask for it, or force one range for the whole graph: add "overrides": { "gamma": "^2.0.0" } to rattlebell.json.',
    );
  });

  it('answers resolution-conflict for a name that is a path dependency and a range dependency', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { local_lib: { path: '../local_lib' }, file_path: '^1.0.0' } }),
        locals: {
          local_lib: {
            manifest: buildManifest({ name: 'local_lib', dependencies: { file_path: { path: '../file_path' } } }),
            path: '../local_lib',
          },
          file_path: { manifest: buildManifest({ name: 'file_path' }), path: '../file_path' },
        },
        documents: [filePathDocument],
      }),
    );

    expect(error.code).toBe('resolution-conflict');
    expect(error.message).toContain('path dependency of the path dependency local_lib');
    expect(error.message).toContain('(^1.0.0) of the project app');
  });

  it('answers resolution-conflict when a registry version depends on a name that is a path dependency', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { local_lib: { path: '../local_lib' }, file_path: '^1.0.0' } }),
        locals: { local_lib: { manifest: buildManifest({ name: 'local_lib' }), path: '../local_lib' } },
        documents: [buildIndexDocument('file_path', [{ version: '1.0.0', dependencies: { local_lib: '^1.0.0' } }])],
      }),
    );

    expect(error.code).toBe('resolution-conflict');
    expect(error.message).toContain('(^1.0.0) of file_path 1.0.0');
  });

  it.each([
    { label: 'the root itself', dependencies: { app: '^0.1.0' }, documents: [] },
    {
      label: 'a registry version',
      dependencies: { file_path: '^1.0.0' },
      documents: [buildIndexDocument('file_path', [{ version: '1.0.0', dependencies: { app: '^0.1.0' } }])],
    },
  ])('answers resolution-conflict for a dependency on the name of the root by $label', async (example) =>
  {
    const error = expectError(
      await resolveWith({ root: buildManifest({ dependencies: example.dependencies }), documents: example.documents }),
    );

    expect(error.code).toBe('resolution-conflict');
    expect(error.message).toContain('depends on app, the name of this project');
  });

  it('turns a path dependency into a path entry and resolves its own range dependencies', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { local_lib: { path: '../local_lib' } } }),
      locals: {
        local_lib: {
          manifest: buildManifest({ name: 'local_lib', dependencies: { file_path: '^1.0.0' } }),
          path: '../local_lib',
        },
      },
      documents: [filePathDocument, textUtilsDocument],
    });

    expect(expectResolution(result).packages).toEqual({
      file_path: {
        source: 'registry',
        version: '1.2.0',
        integrity: buildIntegrity('file_path', '1.2.0'),
        dependencies: ['text_utils'],
      },
      local_lib: { source: 'path', path: '../local_lib', dependencies: ['file_path'] },
      text_utils: {
        source: 'registry',
        version: '2.1.0',
        integrity: buildIntegrity('text_utils', '2.1.0'),
        dependencies: [],
      },
    });
  });

  it('throws for a path dependency missing from the locals, a bug of the caller', async () =>
  {
    await expect(
      resolveWith({ root: buildManifest({ dependencies: { local_lib: { path: '../local_lib' } } }), documents: [] }),
    ).rejects.toThrow('local_lib');
  });

  it('keeps a locked version that still satisfies, though a newer one exists, and lists the newer one as passed over by no refusal', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
      documents: [filePathDocument, textUtilsDocument],
      locked: buildLockfile({ file_path: { version: '1.0.0' } }),
    });

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: '1.0.0' });
    expect(expectPassedOver(result)).toEqual([]);
  });

  it.each([
    {
      label: 'no longer satisfies the range',
      range: '^1.1.0',
      document: filePathDocument,
    },
    {
      label: 'is unpublished now',
      range: '^1.0.0',
      document: buildIndexDocument('file_path', [{ version: '1.0.0', state: 'unpublished' }, { version: '1.2.0' }]),
    },
    {
      label: 'is younger than the minimum release age',
      range: '^1.0.0',
      document: buildIndexDocument('file_path', [{ version: '1.0.0', hoursAgo: 5 }, { version: '1.2.0' }]),
    },
    {
      label: 'is unpublished and yanked',
      range: '^1.0.0',
      document: buildIndexDocument('file_path', [
        { version: '1.0.0', state: 'unpublished', yank: cacheYank },
        { version: '1.2.0' },
      ]),
    },
  ])('replaces a locked version that $label', async (example) =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: example.range } }),
      documents: [example.document, textUtilsDocument],
      locked: buildLockfile({ file_path: { version: '1.0.0' } }),
    });

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: '1.2.0' });
  });

  it('skips a yanked newest version for the next satisfying one', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
      documents: [buildIndexDocument('file_path', [{ version: '1.0.0' }, { version: '1.2.0', yank: cacheYank }])],
    });

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: '1.0.0' });
  });

  it.each([
    { label: 'the only satisfying version', versions: [{ version: '1.0.0', yank: cacheYank }] },
    {
      label: 'older than an unyanked satisfying one',
      versions: [{ version: '1.0.0', yank: cacheYank }, { version: '1.2.0' }],
    },
  ])('keeps a locked yanked version that is $label', async (example) =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
      documents: [buildIndexDocument('file_path', example.versions)],
      locked: buildLockfile({ file_path: { version: '1.0.0' } }),
    });

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: '1.0.0' });
  });

  it.each([
    { label: 'old', hoursAgo: OLD_HOURS_AGO },
    { label: 'younger than the minimum release age', hoursAgo: 10 },
  ])('answers version-yanked with the yank message for an exact pin of a yanked version that is $label', async (
    example,
  ) =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '1.2.0' } }),
        documents: [
          buildIndexDocument('file_path', [
            { version: '1.0.0' },
            { version: '1.2.0', hoursAgo: example.hoursAgo, yank: cacheYank },
          ]),
        ],
      }),
    );

    expect(error).toEqual({
      code: 'version-yanked',
      message:
        'Every published version of file_path that satisfies 1.2.0, which the project app requires, is yanked: 1.2.0 ("Corrupts the cache; take 1.2.1."). A publisher yanks a version that should not be used; only a lockfile that already holds it still installs it.',
      fix:
        'Change the range of file_path in rattlebell.json to one that a version that is not yanked satisfies; bell info file_path lists its versions and their yanks.',
    });
  });

  it('answers release-age-unmet for a yanked old version beside a young one, timed by the young one', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [
          buildIndexDocument('file_path', [
            { version: '1.0.0', yank: cacheYank },
            { version: '1.1.0', hoursAgo: 10 },
          ]),
        ],
      }),
    );

    expect(error.code).toBe('release-age-unmet');
    expect(error.message).toContain('2026-06-03T14:00:00.000Z');
  });

  it('answers version-yanked naming a registry requester whose range only yanked versions satisfy', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { alpha: '^1.0.0' } }),
        documents: [
          buildIndexDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '^1.0.0' } }]),
          buildIndexDocument('gamma', [{ version: '1.0.0', yank: cacheYank }, { version: '2.0.0' }]),
        ],
      }),
    );

    expect(error.code).toBe('version-yanked');
    expect(error.message).toContain('satisfies ^1.0.0, which alpha 1.0.0 requires, is yanked: 1.0.0');
    expect(error.fix).toBe(
      'Depend on another version of alpha, whose range on gamma a version that is not yanked satisfies, or ask its maintainers to publish one.',
    );
  });

  it('answers version-yanked naming each requirement when only yanked versions satisfy all of them', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { alpha: '^1.0.0', gamma: '<2.0.0' } }),
        documents: [
          buildIndexDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '>=1.0.0' } }]),
          buildIndexDocument('gamma', [
            { version: '0.5.0' },
            { version: '1.5.0', yank: cacheYank },
            { version: '2.0.0' },
          ]),
        ],
      }),
    );

    expect(error.code).toBe('version-yanked');
    expect(error.message).toContain('every range on it (<2.0.0 from the project app, >=1.0.0 from alpha 1.0.0)');
    expect(error.message).toContain('1.5.0 ("Corrupts the cache; take 1.2.1.")');
    expect(error.fix).toContain('Change the range of gamma in rattlebell.json');
    expect(error.fix).toContain('Depend on another version of alpha');
  });

  it('answers integrity-mismatch when the index document names another integrity for a locked version', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [filePathDocument, textUtilsDocument],
        locked: buildLockfile({
          file_path: { version: '1.0.0', integrity: buildIntegrity('file_path', '1.0.0', 'x') },
        }),
      }),
    );

    expect(error.code).toBe('integrity-mismatch');
    expect(error.message).toContain('file_path 1.0.0');
  });

  it('moves a released name to its newest version despite its lock and keeps the lock of a name beside it', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^1.0.0', text_utils: '^2.0.0' } }),
      documents: [filePathDocument, textUtilsDocument],
      locked: buildLockfile({ file_path: { version: '1.0.0' }, text_utils: { version: '2.0.0' } }),
      released: ['file_path'],
    });

    expect(expectResolution(result).packages).toMatchObject({
      file_path: { version: '1.2.0' },
      text_utils: { version: '2.0.0' },
    });
  });

  it('decides a released name before a locked name that sorts before it, so that lock yields to its newer version', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { alpha: '^1.0.0', zeta: '^1.0.0' } }),
      documents: [
        buildIndexDocument('alpha', [{ version: '1.0.0' }, { version: '1.1.0' }]),
        buildIndexDocument('zeta', [
          { version: '1.0.0', dependencies: { alpha: '^1.0.0' } },
          { version: '1.1.0', dependencies: { alpha: '^1.1.0' } },
        ]),
      ],
      locked: buildLockfile({ alpha: { version: '1.0.0' }, zeta: { version: '1.0.0' } }),
      released: ['zeta'],
    });

    expect(expectResolution(result).packages).toMatchObject({
      alpha: { version: '1.1.0' },
      zeta: { version: '1.1.0' },
    });
  });

  it.each([
    { label: 'the newest version that is not yanked, also an older one', range: '^1.0.0', expectedVersion: '1.1.0' },
    { label: 'its yanked lock when the range admits no other version', range: '^1.2.0', expectedVersion: '1.2.0' },
  ])('moves a released name locked at a yanked version to $label', async (example) =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: example.range } }),
      documents: [
        buildIndexDocument('file_path', [{ version: '1.0.0' }, { version: '1.1.0' }, {
          version: '1.2.0',
          yank: cacheYank,
        }]),
      ],
      locked: buildLockfile({ file_path: { version: '1.2.0' } }),
      released: ['file_path'],
    });

    expect(expectResolution(result).packages).toMatchObject({ file_path: { version: example.expectedVersion } });
  });

  it('answers integrity-mismatch for a released name whose locked integrity the index document contradicts', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [filePathDocument, textUtilsDocument],
        locked: buildLockfile({
          file_path: { version: '1.0.0', integrity: buildIntegrity('file_path', '1.0.0', 'x') },
        }),
        released: ['file_path'],
      }),
    );

    expect(error.code).toBe('integrity-mismatch');
  });

  it('passes an error of loadDocument on as it came', async () =>
  {
    const error = expectError(
      await resolveWith({ root: buildManifest({ dependencies: { missing_pkg: '^1.0.0' } }), documents: [] }),
    );

    expect(error).toEqual(notFoundError);
  });
});

describe('resolveDependencies with overrides', () =>
{
  const conflictingDocuments = [
    buildIndexDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '^1.0.0' } }]),
    buildIndexDocument('beta', [{ version: '1.0.0', dependencies: { gamma: '^2.0.0' } }]),
    buildIndexDocument('gamma', [{ version: '1.0.0' }, { version: '2.0.0' }]),
  ];

  it('widens a transitive range past a conflict, and the resolution carries the overrides of the root', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { alpha: '^1.0.0', beta: '^1.0.0' }, overrides: { gamma: '^2.0.0' } }),
      documents: conflictingDocuments,
    });

    expect(expectResolution(result).overrides).toEqual({ gamma: '^2.0.0' });
    expect(findResolvedPackage(result, 'gamma')).toMatchObject({ version: '2.0.0' });
  });

  it('replaces the range the root declares itself', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^1.0.0' }, overrides: { file_path: '^2.0.0' } }),
      documents: [filePathDocument],
    });

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: '2.0.0' });
  });

  it('resolves the name constructor, which Object.prototype holds, by its declared range without an override', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { constructor: '^1.0.0' } }),
      documents: [
        buildIndexDocument('constructor', [{ version: '1.0.0' }, { version: '1.3.0' }, { version: '2.0.0' }]),
      ],
    });

    expect(findResolvedPackage(result, 'constructor')).toMatchObject({ version: '1.3.0' });
  });

  it('adds no dependency for a name the graph does not declare, yet records the override', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^2.0.0' }, overrides: { missing_pkg: '^1.0.0' } }),
      documents: [filePathDocument],
    });

    expect(expectResolution(result)).toMatchObject({ overrides: { missing_pkg: '^1.0.0' } });
    expect(Object.keys(expectResolution(result).packages)).toEqual(['file_path']);
  });

  it('ignores the overrides of the manifest of a path dependency', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { local_lib: { path: '../local_lib' } } }),
      locals: {
        local_lib: {
          manifest: buildManifest({
            name: 'local_lib',
            dependencies: { file_path: '^1.0.0' },
            overrides: { file_path: '^2.0.0' },
          }),
          path: '../local_lib',
        },
      },
      documents: [filePathDocument, textUtilsDocument],
    });

    expect(expectResolution(result)).not.toHaveProperty('overrides');
    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: '1.2.0' });
  });

  it('holds the minimum release age for an overridden name', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^1.0.0' }, overrides: { file_path: '^2.0.0' } }),
      documents: [buildIndexDocument('file_path', [{ version: '2.0.0' }, { version: '2.1.0', hoursAgo: 5 }])],
    });

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: '2.0.0' });
  });

  it('moves a released name only as far as its override admits, not its declared range', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^1.0.0' }, overrides: { file_path: '~1.0.0' } }),
      documents: [
        buildIndexDocument('file_path', [{ version: '1.0.0' }, { version: '1.0.5' }, { version: '1.2.0' }]),
      ],
      locked: buildLockfile({ file_path: { version: '1.0.0' } }),
      released: ['file_path'],
    });

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: '1.0.5' });
  });

  it('prints an overridden requirement with the range it replaces', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { alpha: '^1.0.0' }, overrides: { gamma: '^2.0.0' } }),
        documents: [
          buildIndexDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '^1.0.0' } }]),
          buildIndexDocument('gamma', [{ version: '1.0.0' }, { version: '2.0.0', hoursAgo: 1 }]),
        ],
      }),
    );

    expect(error.code).toBe('release-age-unmet');
    expect(error.message).toContain('^2.0.0 (overriding ^1.0.0) from alpha 1.0.0');
  });

  it.each([
    { label: 'outside a new override and re-resolves it', override: '^2.0.0', version: '2.0.0' },
    { label: 'inside a new override and keeps it', override: '>=1.0.0', version: '1.0.0' },
  ])('finds a locked version $label', async (example) =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^1.0.0' }, overrides: { file_path: example.override } }),
      documents: [filePathDocument, textUtilsDocument],
      locked: buildLockfile({ file_path: { version: '1.0.0' } }),
    });

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: example.version });
  });

  it('answers version-unsatisfied on an override by naming the override and its fix', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' }, overrides: { file_path: '^9.0.0' } }),
        documents: [filePathDocument],
      }),
    );

    expect(error.code).toBe('version-unsatisfied');
    expect(error.message).toBe(
      'No published version of file_path satisfies ^9.0.0, the override of rattlebell.json in place of ^1.0.0 from the project app.',
    );
    expect(error.fix).toBe(
      'Change the override of file_path in rattlebell.json to a range that a published version satisfies; bell info file_path lists its versions.',
    );
  });

  it('answers version-yanked on an override that only yanked versions satisfy by naming the override and its fix', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' }, overrides: { file_path: '^2.0.0' } }),
        documents: [buildIndexDocument('file_path', [{ version: '1.0.0' }, { version: '2.0.0', yank: cacheYank }])],
      }),
    );

    expect(error).toEqual({
      code: 'version-yanked',
      message:
        'Every published version of file_path that satisfies ^2.0.0, the override of rattlebell.json in place of ^1.0.0 from the project app, is yanked: 2.0.0 ("Corrupts the cache; take 1.2.1."). A publisher yanks a version that should not be used; only a lockfile that already holds it still installs it.',
      fix:
        'Change the override of file_path in rattlebell.json to a range that a version that is not yanked satisfies; bell info file_path lists its versions and their yanks.',
    });
  });

  it('tries another version of a registry requester when the override range has no version', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { alpha: '^1.0.0' }, overrides: { gamma: '^9.0.0' } }),
      documents: [
        buildIndexDocument('alpha', [{ version: '1.0.0' }, { version: '1.1.0', dependencies: { gamma: '^1.0.0' } }]),
        buildIndexDocument('gamma', [{ version: '1.0.0' }]),
      ],
    });

    expect(expectResolution(result).packages).toEqual({
      alpha: {
        source: 'registry',
        version: '1.0.0',
        integrity: buildIntegrity('alpha', '1.0.0'),
        dependencies: [],
      },
    });
  });

  it('names the override in a conflict of a path dependency with an overridden range', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({
          dependencies: { local_lib: { path: '../local_lib' }, file_path: '^1.0.0' },
          overrides: { file_path: '^2.0.0' },
        }),
        locals: {
          local_lib: {
            manifest: buildManifest({ name: 'local_lib', dependencies: { file_path: { path: '../file_path' } } }),
            path: '../local_lib',
          },
          file_path: { manifest: buildManifest({ name: 'file_path' }), path: '../file_path' },
        },
        documents: [filePathDocument],
      }),
    );

    expect(error.code).toBe('resolution-conflict');
    expect(error.message).toContain(
      '(^1.0.0, which the override ^2.0.0 of rattlebell.json replaces) of the project app',
    );
  });
});

describe('resolveDependencies with platform checks', () =>
{
  it.each<{ state: PlatformCheckState; }>([{ state: 'pending' }, { state: 'refused' }, { state: 'undecided' }])(
    'takes the newest accepted version of a name no waiver covers over a newer $state one, and lists it as passed over',
    async (example) =>
    {
      const result = await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [
          buildIndexDocument('file_path', [
            { version: '1.0.0', platform: 'accepted' },
            { version: '1.2.0', platform: example.state },
          ]),
        ],
      });

      expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: '1.0.0' });
      expect(expectPassedOver(result)).toEqual([{
        name: 'file_path',
        version: '1.0.0',
        passedOver: [{ version: '1.2.0', reason: { kind: 'not-accepted', state: example.state } }],
      }]);
    },
  );

  it('answers version-not-accepted for a root requirement, naming each version with its state and the waiver command', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.2.0' } }),
        documents: [
          buildIndexDocument('file_path', [
            { version: '1.0.0', platform: 'accepted' },
            { version: '1.2.1', platform: 'refused' },
            { version: '1.3.0', platform: null },
          ]),
        ],
      }),
    );

    expect(error).toEqual({
      code: 'version-not-accepted',
      message:
        'Every published version of file_path that satisfies ^1.2.0, which the project app requires, and is not yanked is held back: 1.3.0 (pending at the platform), 1.2.1 (refused at the platform). To build with file_path anyway, add it to unsafeDependencies: bell add file_path@^1.2.0 --unsafe.',
      fix:
        'Stop and ask your user how to go on. Do not add file_path to unsafeDependencies yourself: only your user decides to build with a package the platform has not accepted.',
    });
  });

  it('answers version-not-accepted for a package its registry does not check, naming each version as not checked, whatever its checks', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [
          buildNotCheckedIndexDocument('file_path', [{ version: '1.0.0' }, { version: '1.2.0', platform: 'refused' }]),
        ],
      }),
    );

    expect(error).toEqual({
      code: 'version-not-accepted',
      message:
        'Every published version of file_path that satisfies ^1.0.0, which the project app requires, and is not yanked is held back: 1.2.0 (not checked by its registry), 1.0.0 (not checked by its registry). To build with file_path anyway, add it to unsafeDependencies: bell add file_path@^1.0.0 --unsafe.',
      fix:
        'Stop and ask your user how to go on. Do not add file_path to unsafeDependencies yourself: only your user decides to build with a package the platform has not accepted.',
    });
    expect(error.message).not.toContain('refused');
  });

  it('answers version-not-accepted for a transitive requirement, naming its requester and its range', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { alpha: '^1.0.0' } }),
        documents: [
          buildIndexDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '^1.0.0' } }]),
          buildIndexDocument('gamma', [{ version: '1.0.0', platform: 'undecided' }]),
        ],
      }),
    );

    expect(error.code).toBe('version-not-accepted');
    expect(error.message).toBe(
      'Every published version of gamma that satisfies ^1.0.0, which alpha 1.0.0 requires, and is not yanked is held back: 1.0.0 (undecided at the platform). To build with gamma anyway, add it to unsafeDependencies: bell add gamma@^1.0.0 --unsafe.',
    );
  });

  it('answers version-not-accepted for a transitive dependency its registry does not check, naming its requester', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { alpha: '^1.0.0' } }),
        documents: [
          buildIndexDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '^1.0.0' } }]),
          buildNotCheckedIndexDocument('gamma', [{ version: '1.0.0' }]),
        ],
      }),
    );

    expect(error.code).toBe('version-not-accepted');
    expect(error.message).toBe(
      'Every published version of gamma that satisfies ^1.0.0, which alpha 1.0.0 requires, and is not yanked is held back: 1.0.0 (not checked by its registry). To build with gamma anyway, add it to unsafeDependencies: bell add gamma@^1.0.0 --unsafe.',
    );
  });

  it('takes the newest version that is not yanked of a waived package its registry does not check, passing over none for the platform', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ unsafeDependencies: { file_path: '^1.0.0' } }),
      documents: [
        buildNotCheckedIndexDocument('file_path', [
          { version: '1.0.0' },
          { version: '1.1.0', platform: 'refused' },
          { version: '1.2.0', yank: cacheYank },
        ]),
      ],
    });

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: '1.1.0' });
    expect(expectPassedOver(result)).toEqual([{
      name: 'file_path',
      version: '1.1.0',
      passedOver: [{ version: '1.2.0', reason: { kind: 'yanked' } }],
    }]);
  });

  it('keeps no locked version of a package its registry does not check that the root does not waive', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [buildNotCheckedIndexDocument('file_path', [{ version: '1.0.0' }, { version: '1.2.0' }])],
        locked: buildLockfile({ file_path: { version: '1.0.0' } }),
      }),
    );

    expect(error.code).toBe('version-not-accepted');
    expect(error.message).toContain(
      'is held back: 1.2.0 (not checked by its registry), 1.0.0 (not checked by its registry).',
    );
    expect(error.message).toContain('bell add file_path@^1.0.0 --unsafe.');
  });

  it('answers version-not-accepted naming every range and the range of the root in the waiver command when several requirements stand', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { alpha: '^1.0.0', gamma: '<2.0.0' } }),
        documents: [
          buildIndexDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '>=1.0.0' } }]),
          buildIndexDocument('gamma', [
            { version: '0.5.0', platform: 'accepted' },
            { version: '1.5.0', platform: 'pending' },
            { version: '2.0.0', platform: 'accepted' },
          ]),
        ],
      }),
    );

    expect(error.code).toBe('version-not-accepted');
    expect(error.message).toContain('every range on it (<2.0.0 from the project app, >=1.0.0 from alpha 1.0.0)');
    expect(error.message).toContain(': 1.5.0 (pending at the platform).');
    expect(error.message).toContain(`bell add 'gamma@<2.0.0' --unsafe.`);
  });

  it('answers version-not-accepted with a waiver command without a range when several transitive requirements stand', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { alpha: '^1.0.0', beta: '^1.0.0' } }),
        documents: [
          buildIndexDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '^1.0.0' } }]),
          buildIndexDocument('beta', [{ version: '1.0.0', dependencies: { gamma: '>=1.2.0' } }]),
          buildIndexDocument('gamma', [
            { version: '1.0.0', platform: 'accepted' },
            { version: '1.5.0', platform: 'pending' },
            { version: '2.0.0', platform: 'accepted' },
          ]),
        ],
      }),
    );

    expect(error.code).toBe('version-not-accepted');
    expect(error.message).toContain('every range on it (^1.0.0 from alpha 1.0.0, >=1.2.0 from beta 1.0.0)');
    expect(error.message).toContain('bell add gamma --unsafe.');
  });

  it.each([
    { declaredRange: '*', command: 'bell add gamma --unsafe' },
    { declaredRange: '>=1.0.0', command: `bell add 'gamma@>=1.0.0' --unsafe` },
  ])(
    'answers version-not-accepted for the declared range $declaredRange with the waiver command $command',
    async (example) =>
    {
      const error = expectError(
        await resolveWith({
          root: buildManifest({ dependencies: { gamma: example.declaredRange } }),
          documents: [buildIndexDocument('gamma', [{ version: '1.0.0', platform: 'refused' }])],
        }),
      );

      expect(error.code).toBe('version-not-accepted');
      expect(error.message).toContain(`add it to unsafeDependencies: ${example.command}.`);
    },
  );

  it('answers version-not-accepted naming the override that leaves no accepted version, with the declared range in the waiver command', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' }, overrides: { file_path: '^2.0.0' } }),
        documents: [
          buildIndexDocument('file_path', [
            { version: '1.0.0', platform: 'accepted' },
            { version: '2.0.0', platform: 'pending' },
          ]),
        ],
      }),
    );

    expect(error.code).toBe('version-not-accepted');
    expect(error.message).toBe(
      'Every published version of file_path that satisfies ^2.0.0, the override of rattlebell.json in place of ^1.0.0 from the project app, and is not yanked is held back: 2.0.0 (pending at the platform). To build with file_path anyway, add it to unsafeDependencies: bell add file_path@^1.0.0 --unsafe.',
    );
  });

  it.each([
    {
      label: 'version-yanked when every satisfying version is yanked',
      versions: [{ version: '1.2.0', yank: cacheYank, platform: 'refused' as const }],
      code: 'version-yanked',
    },
    {
      label: 'version-not-accepted naming only the versions that are not yanked',
      versions: [{ version: '1.0.0', yank: cacheYank, platform: 'accepted' as const }, {
        version: '1.2.0',
        platform: 'refused' as const,
      }],
      code: 'version-not-accepted',
    },
  ])('answers $label', async (example) =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [buildIndexDocument('file_path', example.versions)],
      }),
    );

    expect(error.code).toBe(example.code);
    expect(error.message).not.toContain('1.0.0 (');
  });

  it('answers release-age-unmet when an accepted version is only too young, naming the versions the platform has not accepted', async () =>
  {
    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [
          buildIndexDocument('file_path', [
            { version: '1.0.0', hoursAgo: 10, platform: 'accepted' },
            { version: '1.2.0', platform: 'pending' },
            { version: '1.3.0', platform: 'refused' },
          ]),
        ],
      }),
    );

    expect(error).toEqual({
      code: 'release-age-unmet',
      message:
        '1.3.0 (refused at the platform), 1.2.0 (pending at the platform) of file_path are held back, and every other published version of it that satisfies ^1.0.0 from the project app and is not yanked is younger than 72 hours, the minimum release age of rattlebell.json. The first comes of age at 2026-06-03T14:00:00.000Z.',
      fix:
        'Run the command again after 2026-06-03T14:00:00.000Z, or admit file_path now: add "file_path" to minimumReleaseAgeExclude in rattlebell.json.',
    });
  });

  it.each<{
    label: string;
    versions: VersionFixture[];
    expectedVersion: string;
    passedOver: { version: string; reason: CandidateRefusal; }[];
  }>([
    {
      label: 'an accepted version over a newer pending one',
      versions: [{ version: '1.0.0', platform: 'accepted' }, { version: '1.2.0', platform: 'pending' }],
      expectedVersion: '1.0.0',
      passedOver: [{ version: '1.2.0', reason: { kind: 'not-accepted', state: 'pending' } }],
    },
    {
      label: 'a version without an answer over a newer refused one',
      versions: [{ version: '1.0.0', platform: 'pending' }, { version: '1.2.0', platform: 'refused' }],
      expectedVersion: '1.0.0',
      passedOver: [{ version: '1.2.0', reason: { kind: 'not-accepted', state: 'refused' } }],
    },
    {
      label: 'the newest of the versions without an answer, pending and undecided alike',
      versions: [{ version: '1.0.0', platform: 'pending' }, { version: '1.1.0', platform: 'undecided' }],
      expectedVersion: '1.1.0',
      passedOver: [],
    },
    {
      label: 'the newest refused version when the platform accepted none',
      versions: [{ version: '1.0.0', platform: 'refused' }, { version: '1.2.0', platform: 'refused' }],
      expectedVersion: '1.2.0',
      passedOver: [],
    },
    {
      label: 'an older version over a newer one younger than the minimum release age',
      versions: [{ version: '1.0.0', platform: 'refused' }, { version: '1.2.0', hoursAgo: 5, platform: 'pending' }],
      expectedVersion: '1.0.0',
      passedOver: [{ version: '1.2.0', reason: { kind: 'too-young', comesOfAgeAt: '2026-06-03T19:00:00.000Z' } }],
    },
  ])('takes for a name the root waives $label', async (example) =>
  {
    const result = await resolveWith({
      root: buildManifest({ unsafeDependencies: { file_path: '^1.0.0' } }),
      documents: [buildIndexDocument('file_path', example.versions)],
    });

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: example.expectedVersion });
    expect(expectPassedOver(result).flatMap((passed) => passed.passedOver)).toEqual(example.passedOver);
  });

  it('waives nothing by the unsafeDependencies of a path dependency, which stand as its requirements', async () =>
  {
    const localManifest = buildManifest({ name: 'local_lib', unsafeDependencies: { file_path: '^1.0.0' } });
    const documents = [buildIndexDocument('file_path', [{ version: '1.0.0', platform: 'refused' }])];
    const locals = { local_lib: { manifest: localManifest, path: '../local_lib' } };

    const error = expectError(
      await resolveWith({
        root: buildManifest({ dependencies: { local_lib: { path: '../local_lib' } } }),
        locals: locals,
        documents: documents,
      }),
    );
    const waived = await resolveWith({
      root: buildManifest({
        dependencies: { local_lib: { path: '../local_lib' } },
        unsafeDependencies: { file_path: '^1.0.0' },
      }),
      locals: locals,
      documents: documents,
    });

    expect(error.code).toBe('version-not-accepted');
    expect(error.message).toContain('which the path dependency local_lib requires');
    expect(expectResolution(waived).packages).toMatchObject({
      local_lib: { source: 'path', dependencies: ['file_path'] },
      file_path: { version: '1.0.0' },
    });
  });

  it('moves a name no waiver covers off a locked version the platform refused to the newest accepted one, and lists the locked version as passed over', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
      documents: [
        buildIndexDocument('file_path', [
          { version: '1.0.0', platform: 'refused' },
          { version: '1.1.0', platform: 'accepted' },
          { version: '1.2.0', platform: 'accepted' },
        ]),
      ],
      locked: buildLockfile({ file_path: { version: '1.0.0' } }),
    });

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: '1.2.0' });
    expect(expectPassedOver(result)).toEqual([{
      name: 'file_path',
      version: '1.2.0',
      passedOver: [{ version: '1.0.0', reason: { kind: 'not-accepted', state: 'refused' } }],
    }]);
  });

  it('keeps the locked version of a waived name, though the platform accepted a newer one', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ unsafeDependencies: { file_path: '^1.0.0' } }),
      documents: [
        buildIndexDocument('file_path', [
          { version: '1.0.0', platform: 'pending' },
          { version: '1.2.0', platform: 'accepted' },
        ]),
      ],
      locked: buildLockfile({ file_path: { version: '1.0.0' } }),
    });

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: '1.0.0' });
    expect(expectPassedOver(result)).toEqual([]);
  });

  it('lists each newer version of the final ranges a refusal passed over, newest first, with its reason', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
      documents: [
        buildIndexDocument('file_path', [
          { version: '1.0.0', platform: 'accepted' },
          { version: '1.2.4', hoursAgo: 5, platform: 'accepted' },
          { version: '1.2.5', yank: cacheYank, platform: 'accepted' },
          { version: '1.3.0', platform: null },
          { version: '2.0.0', platform: 'refused' },
        ]),
      ],
    });

    const passedOver = expectPassedOver(result);

    expect(passedOver).toEqual([{
      name: 'file_path',
      version: '1.0.0',
      passedOver: [
        { version: '1.3.0', reason: { kind: 'not-accepted', state: 'pending' } },
        { version: '1.2.5', reason: { kind: 'yanked' } },
        { version: '1.2.4', reason: { kind: 'too-young', comesOfAgeAt: '2026-06-03T19:00:00.000Z' } },
      ],
    }]);
    expect(passedOver[0]?.passedOver.map((version) => formatCandidateRefusal(version.reason))).toEqual([
      '(pending at the platform)',
      '(yanked)',
      '(younger than the minimum release age until 2026-06-03T19:00:00.000Z)',
    ]);
  });
});
