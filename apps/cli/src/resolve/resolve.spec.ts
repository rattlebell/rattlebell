import { describe, expect, it } from 'vitest';

import type { VersionCheckState } from '@rattlebell/contract/checks';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedPackage, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument, VersionYank } from '@rattlebell/contract/package-document';
import type { SpecPackageCheck } from '@rattlebell/contract/package-document.fixtures';
import type { SearchBudget } from '@rattlebell/resolver/search';
import type {
  CandidateContext,
  CandidateRefusal,
  YoungVersionRule,
  YoungVersionSearchRule,
} from '@rattlebell/resolver/version-refusals';

import type { SpecAgedVersion } from '../testing/package-documents.ts';
import type {
  LoadDocument,
  LocalPackage,
  NeededReleaseAgeExclusions,
  PassedOverPackage,
  ProjectGraph,
  ProjectGraphSearch,
  PublishedVersionSearchResolved,
  Resolution,
  WaitingFix,
} from './resolve.ts';

import { lockfileFormat2Schema } from '@rattlebell/contract/lockfile';
import { projectManifestSchema } from '@rattlebell/contract/manifest';
import { packageNameSchema } from '@rattlebell/contract/names';
import {
  buildSpecAcceptedCheck,
  buildSpecVersionAdvisory,
  specAcceptedElsewhere,
  specCompiler,
  specOtherCompiler,
} from '@rattlebell/contract/package-document.fixtures';
import { anyVersionRange, versionSchema } from '@rattlebell/contract/versions';
import {
  buildContradictingRootRanges,
  buildContradictingVersions,
} from '@rattlebell/resolver/contradicting-packages.fixtures';
import { SPEC_NOW } from '@rattlebell/resolver/range-judgment.fixtures';
import { buildCandidateContext, formatVersionRefusal } from '@rattlebell/resolver/version-refusals';
import { specAcceptedElsewhereRefusal } from '@rattlebell/resolver/version-refusals.fixtures';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildSpecAgedPackageDocument, buildSpecIntegrity, SPEC_OLD_HOURS_AGO } from '../testing/package-documents.ts';
import { getSpecLockedVersions } from '../testing/resolver-world.ts';
import {
  loadNeededReleaseAgeExclusions,
  resolveDependencies,
  searchNeededReleaseAgeExclusions,
  searchProjectGraph,
  searchPublishedVersions,
} from './resolve.ts';

type ManifestFixture = {
  name?: string;
  dependencies?: Record<string, string | { path: string; }>;
  unsafeDependencies?: Record<string, string>;
  failedProofDependencies?: Record<string, string>;
  minimumReleaseAgeHours?: number;
  minimumReleaseAgeExclude?: string[];
  overrides?: Record<string, string>;
};

type Registry = {
  loadDocument: LoadDocument;
  loadedNames: string[];
};

const buildPackageDocument = (name: string, versions: SpecAgedVersion[]): PackageDocument =>
{
  return buildSpecAgedPackageDocument({ name: name, now: SPEC_NOW, versions: versions });
};

// A document whose versions nobody asked a check of.
const buildNotCheckedPackageDocument = (
  name: string,
  versions: Omit<SpecAgedVersion, 'platform'>[],
): PackageDocument =>
{
  return buildPackageDocument(name, versions.map((version) => ({ ...version, platform: 'not-checked' })));
};

const buildManifest = (fixture: ManifestFixture): ProjectManifest =>
{
  return projectManifestSchema.parse({
    name: fixture.name ?? 'app',
    version: '0.1.0',
    description: 'A project.',
    license: 'MIT',
    dependencies: fixture.dependencies ?? {},
    unsafeDependencies: fixture.unsafeDependencies,
    failedProofDependencies: fixture.failedProofDependencies,
    minimumReleaseAgeHours: fixture.minimumReleaseAgeHours,
    minimumReleaseAgeExclude: fixture.minimumReleaseAgeExclude,
    overrides: fixture.overrides,
  });
};

const buildLocals = (locals: Record<string, LocalPackage>): Record<PackageName, LocalPackage> =>
{
  return Object.fromEntries(Object.entries(locals).map(([name, local]) => [packageNameSchema.parse(name), local]));
};

const buildLockfile = (
  packages: Record<string, { version: string; integrity?: string; dependencies?: string[]; }>,
): LockfileFormat2 =>
{
  return lockfileFormat2Schema.parse({
    formatVersion: 2,
    packages: Object.fromEntries(
      Object.entries(packages).map(([name, locked]) =>
      {
        return [name, {
          source: 'registry',
          version: locked.version,
          integrity: locked.integrity ?? buildSpecIntegrity(name, locked.version),
          dependencies: locked.dependencies ?? [],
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

const buildRegistry = (documents: PackageDocument[]): Registry =>
{
  const loadedNames: string[] = [];

  return {
    loadDocument: (name) =>
    {
      loadedNames.push(name);
      const document = documents.find((candidate) => candidate.name === name);
      const result: BellResult<PackageDocument> = document === undefined
        ? { success: false, error: notFoundError }
        : { success: true, value: document };

      return Promise.resolve(result);
    },
    loadedNames: loadedNames,
  };
};

const resolveWith = (params: {
  root: ProjectManifest;
  // Left out for a project without a pin.
  compiler?: CompilerIdentity;
  documents: PackageDocument[];
  locals?: Record<string, LocalPackage>;
  locked?: LockfileFormat2;
  released?: string[];
  // Left out for a command that waits for the age.
  young?: YoungVersionRule;
  registry?: string;
}): Promise<BellResult<Resolution>> =>
{
  return resolveDependencies({
    registry: params.registry ?? null,
    root: params.root,
    compiler: params.compiler ?? null,
    locals: buildLocals(params.locals ?? {}),
    loadDocument: buildRegistry(params.documents).loadDocument,
    now: SPEC_NOW,
    young: params.young ?? { kind: 'wait' },
    locked: params.locked ?? null,
    released: new Set((params.released ?? []).map((name) => packageNameSchema.parse(name))),
  });
};

const expectResolution = (result: BellResult<Resolution>): LockfileFormat2 =>
{
  return getSpecValue(result).lockfile;
};

const expectPassedOver = (result: BellResult<Resolution>): PassedOverPackage[] =>
{
  return getSpecValue(result).passedOver;
};

const findResolvedPackage = (result: BellResult<Resolution>, name: string): LockedPackage | undefined =>
{
  return expectResolution(result).packages[packageNameSchema.parse(name)];
};

const filePathDocument = buildPackageDocument('file_path', [
  { version: '1.0.0' },
  { version: '1.2.0', dependencies: { text_utils: '^2.0.0' } },
  { version: '2.0.0' },
]);

const cacheYank: VersionYank = {
  message: 'Corrupts the cache; take 1.2.1.',
  yankedAt: '2026-05-20T00:00:00.000Z',
};

const textUtilsDocument = buildPackageDocument('text_utils', [
  { version: '2.0.0' },
  { version: '2.1.0' },
  { version: '3.0.0' },
]);

describe('resolveDependencies', () =>
{
  it('starts the children of independent decisions together and still reads a shared dependency once', async () =>
  {
    const registry = buildRegistry([
      buildPackageDocument('alpha', [{ version: '1.0.0', dependencies: { first: '*', shared: '*' } }]),
      buildPackageDocument('beta', [{ version: '1.0.0', dependencies: { second: '*', shared: '*' } }]),
      ...['first', 'second', 'shared'].map((name) => buildPackageDocument(name, [{ version: '1.0.0' }])),
    ]);
    const gate = Promise.withResolvers<void>();
    const resolution = resolveDependencies({
      root: buildManifest({ dependencies: { alpha: '*', beta: '*' } }),
      compiler: null,
      locals: {},
      readAhead: true,
      loadDocument: async (name) =>
      {
        const loaded = registry.loadDocument(name);

        if (name !== 'alpha' && name !== 'beta')
        {
          await gate.promise;
        }

        return loaded;
      },
      now: SPEC_NOW,
      young: { kind: 'wait' },
      locked: null,
      released: new Set(),
      registry: null,
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    const started = registry.loadedNames.toSorted();
    gate.resolve();

    expect((await resolution).success).toBe(true);
    expect(started).toEqual(['alpha', 'beta', 'first', 'second', 'shared']);
    expect(registry.loadedNames.toSorted()).toEqual(started);
  });

  it('reads the reachable lock graph together, skipping unrelated names and ignoring an unused failure', async () =>
  {
    const registry = buildRegistry([
      buildPackageDocument('alpha', [{ version: '1.0.0', dependencies: { beta: '*' } }]),
      buildPackageDocument('beta', [{ version: '1.0.0' }]),
    ]);
    const gate = Promise.withResolvers<void>();
    const resolution = resolveDependencies({
      root: buildManifest({ dependencies: { alpha: '*' } }),
      compiler: null,
      locals: {},
      readAhead: true,
      loadDocument: async (name) =>
      {
        const loaded = registry.loadDocument(name);
        await gate.promise;

        return loaded;
      },
      now: SPEC_NOW,
      young: { kind: 'wait' },
      locked: buildLockfile({
        alpha: { version: '1.0.0', dependencies: ['beta'] },
        beta: { version: '1.0.0', dependencies: ['stale'] },
        stale: { version: '1.0.0', dependencies: ['alpha'] },
        unrelated: { version: '1.0.0' },
      }),
      released: new Set(),
      registry: null,
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    const started = registry.loadedNames.toSorted();
    gate.resolve();

    expect(Object.keys(expectResolution(await resolution).packages).toSorted()).toEqual(['alpha', 'beta']);
    expect(started).toEqual(['alpha', 'beta', 'stale']);
    expect(registry.loadedNames.toSorted()).toEqual(started);
  });

  it('resolves a range to the newest satisfying published version, with its integrity and dependency names', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
      documents: [filePathDocument, textUtilsDocument],
    });

    expect(expectResolution(result)).toEqual({
      packages: {
        file_path: {
          source: 'registry',
          version: '1.2.0',
          integrity: buildSpecIntegrity('file_path', '1.2.0'),
          dependencies: ['text_utils'],
        },
        text_utils: {
          source: 'registry',
          version: '2.1.0',
          integrity: buildSpecIntegrity('text_utils', '2.1.0'),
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
        buildPackageDocument('file_path', [{ version: '1.0.0' }, { version: '1.3.0', state: 'unpublished' }]),
      ],
    });

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: '1.0.0' });
  });

  it('skips a version younger than the minimum release age and picks an older match', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
      documents: [buildPackageDocument('file_path', [{ version: '1.0.0' }, { version: '1.3.0', hoursAgo: 71 }])],
    });

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: '1.0.0' });
  });

  it('picks the newest match however young with a minimum release age of 0', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^1.0.0' }, minimumReleaseAgeHours: 0 }),
      documents: [buildPackageDocument('file_path', [{ version: '1.0.0' }, { version: '1.3.0', hoursAgo: 0 }])],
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
      documents: [buildPackageDocument(example.name, [{ version: '1.0.0' }, { version: '1.3.0', hoursAgo: 1 }])],
    });

    expect(findResolvedPackage(result, example.name)).toMatchObject({ version: '1.3.0' });
  });

  it('unifies two ranges on one name to the newest version satisfying both', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { alpha: '^1.0.0', beta: '^1.0.0' } }),
      documents: [
        buildPackageDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '>=1.1.0' } }]),
        buildPackageDocument('beta', [{ version: '1.0.0', dependencies: { gamma: '<1.3.0' } }]),
        buildPackageDocument('gamma', [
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
      buildPackageDocument('alpha', [{ version: '1.0.0' }, { version: '1.2.0' }, { version: '1.3.0' }]),
      buildPackageDocument('beta', [{ version: '1.0.0', dependencies: { alpha: '<1.3.0' } }]),
    ]);

    const result = await resolveDependencies({
      root: buildManifest({ dependencies: { alpha: '^1.0.0', beta: '^1.0.0' } }),
      compiler: null,
      locals: {},
      loadDocument: registry.loadDocument,
      now: SPEC_NOW,
      young: { kind: 'wait' },
      locked: null,
      released: new Set(),
      registry: null,
    });

    expect(findResolvedPackage(result, 'alpha')).toMatchObject({ version: '1.2.0' });
    expect(registry.loadedNames.toSorted()).toEqual(['alpha', 'beta']);
  });

  it('backtracks past a newest version whose own dependency cannot resolve', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
      documents: [
        buildPackageDocument('file_path', [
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
    const error = getSpecError(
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
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.3.0' } }),
        documents: [
          buildPackageDocument('file_path', [{ version: '1.0.0' }, { version: '1.3.0', state: 'unpublished' }]),
        ],
      }),
    );

    expect(error.code).toBe('version-unsatisfied');
  });

  it('answers release-age-unmet when only too young versions satisfy, and the fix names the exclusion', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { acme__file_path: '^1.0.0' } }),
        documents: [buildPackageDocument('acme__file_path', [{ version: '1.0.0', hoursAgo: 10 }])],
      }),
    );

    expect(error.code).toBe('release-age-unmet');
    expect(error.message).toContain('@acme/file_path');
    expect(error.message).toContain('^1.0.0');
    expect(error.message).toContain('72 hours');
    expect(error.message).toContain('2026-06-03T14:00:00.000Z');
    expect(error.fix).toContain('add "acme__file_path" to minimumReleaseAgeExclude');
  });

  it('answers resolution-conflict for two ranges on one name without a common version, naming both requesters', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { alpha: '^1.0.0', beta: '^1.0.0' } }),
        documents: [
          buildPackageDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '^1.0.0' } }]),
          buildPackageDocument('beta', [{ version: '1.0.0', dependencies: { gamma: '^2.0.0' } }]),
          buildPackageDocument('gamma', [{ version: '1.0.0' }, { version: '2.0.0' }]),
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

  it.each([
    {
      label: 'two packages keep out each other while each satisfies the range of the project',
      dependencies: { gamma: '^1.0.0', alpha: '^1.0.0', beta: '^1.0.0' },
      documents: [
        buildPackageDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '<1.1.0' } }]),
        buildPackageDocument('beta', [{ version: '1.0.0', dependencies: { gamma: '^1.1.0' } }]),
        buildPackageDocument('gamma', [{ version: '1.0.0' }, { version: '1.1.0' }]),
      ],
      message:
        'No version of gamma satisfies every range on it: ^1.0.0 from the project app, <1.1.0 from alpha 1.0.0, ^1.1.0 from beta 1.0.0.',
    },
    {
      label: 'the newest version falls for a package deeper in the graph',
      dependencies: { gamma: '*', alpha: '^1.0.0' },
      documents: [
        buildPackageDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '=1.1.0', beta: '^1.0.0' } }]),
        buildPackageDocument('beta', [{ version: '1.0.0', dependencies: { gamma: '^2.0.0' } }]),
        buildPackageDocument('gamma', [{ version: '1.1.0' }, { version: '2.0.0' }]),
      ],
      message:
        'No version of gamma satisfies every range on it: * from the project app, =1.1.0 from alpha 1.0.0, ^2.0.0 from beta 1.0.0.',
    },
  ])('names ranges that no version satisfies together when $label', async (example) =>
  {
    const error = getSpecError(
      await resolveWith({ root: buildManifest({ dependencies: example.dependencies }), documents: example.documents }),
    );

    expect(error.code).toBe('resolution-conflict');
    expect(error.message).toBe(example.message);
  });

  it('names the dependency that no version satisfies, and not ranges the version above it satisfies', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { alpha: '^1.0.0', beta: '^1.0.0' } }),
        documents: [
          buildPackageDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '^2.0.0' } }, {
            version: '1.1.0',
          }]),
          buildPackageDocument('beta', [{ version: '1.0.0', dependencies: { alpha: '=1.0.0' } }]),
          buildPackageDocument('gamma', [{ version: '1.0.0' }]),
        ],
      }),
    );

    expect(error.code).toBe('version-unsatisfied');
    expect(error.message).toContain('No published version of gamma satisfies ^2.0.0, which alpha 1.0.0 requires');
  });

  it('answers resolution-conflict for a name that is a path dependency and a range dependency', async () =>
  {
    const error = getSpecError(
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
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { local_lib: { path: '../local_lib' }, file_path: '^1.0.0' } }),
        locals: { local_lib: { manifest: buildManifest({ name: 'local_lib' }), path: '../local_lib' } },
        documents: [buildPackageDocument('file_path', [{ version: '1.0.0', dependencies: { local_lib: '^1.0.0' } }])],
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
      documents: [buildPackageDocument('file_path', [{ version: '1.0.0', dependencies: { app: '^0.1.0' } }])],
    },
  ])('answers resolution-conflict for a dependency on the name of the root by $label', async (example) =>
  {
    const error = getSpecError(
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
        integrity: buildSpecIntegrity('file_path', '1.2.0'),
        dependencies: ['text_utils'],
      },
      local_lib: { source: 'path', path: '../local_lib', dependencies: ['file_path'] },
      text_utils: {
        source: 'registry',
        version: '2.1.0',
        integrity: buildSpecIntegrity('text_utils', '2.1.0'),
        dependencies: [],
      },
    });
  });

  it.each([
    ['local_lib'],
    // Object.prototype holds a member of this name.
    ['constructor'],
  ])('throws for the path dependency %s missing from the locals, a bug of the caller', async (name) =>
  {
    await expect(
      resolveWith({ root: buildManifest({ dependencies: { [name]: { path: '../elsewhere' } } }), documents: [] }),
    ).rejects.toThrow(`lack the path dependency ${name}`);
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
      document: buildPackageDocument('file_path', [{ version: '1.0.0', state: 'unpublished' }, { version: '1.2.0' }]),
    },
    {
      label: 'is younger than the minimum release age',
      range: '^1.0.0',
      document: buildPackageDocument('file_path', [{ version: '1.0.0', hoursAgo: 5 }, { version: '1.2.0' }]),
    },
    {
      label: 'is unpublished and yanked',
      range: '^1.0.0',
      document: buildPackageDocument('file_path', [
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
      documents: [buildPackageDocument('file_path', [{ version: '1.0.0' }, { version: '1.2.0', yank: cacheYank }])],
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
      documents: [buildPackageDocument('file_path', example.versions)],
      locked: buildLockfile({ file_path: { version: '1.0.0' } }),
    });

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: '1.0.0' });
  });

  it.each([
    { label: 'old', hoursAgo: SPEC_OLD_HOURS_AGO },
    { label: 'younger than the minimum release age', hoursAgo: 10 },
  ])('answers version-yanked with the yank message for an exact pin of a yanked version that is $label', async (
    example,
  ) =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '1.2.0' } }),
        documents: [
          buildPackageDocument('file_path', [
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
        'Change the range of file_path in rattlebell.json to one that a version that is not yanked satisfies; `bell info file_path` lists its versions and their yanks.',
    });
  });

  it('lists the newest yanked versions up to a limit, each message on one line', async () =>
  {
    const yank: VersionYank = { ...cacheYank, message: 'Corrupts\n\u202ethe cache.' };
    const versions = ['1.0.0', '1.1.0', '1.2.0', '1.3.0', '1.4.0', '1.5.0', '1.6.0'].map((version): SpecAgedVersion =>
    {
      return { version: version, yank: yank };
    });
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [buildPackageDocument('file_path', versions)],
      }),
    );

    expect(error.code).toBe('version-yanked');
    expect(error.message).toContain(
      'is yanked: 1.6.0 ("Corrupts the cache."), 1.5.0 ("Corrupts the cache."), 1.4.0 ("Corrupts the cache."), 1.3.0 ("Corrupts the cache."), 1.2.0 ("Corrupts the cache."), and 2 more. A publisher',
    );
  });

  it('answers release-age-unmet for a yanked old version beside a young one, timed by the young one', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [
          buildPackageDocument('file_path', [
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
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { alpha: '^1.0.0' } }),
        documents: [
          buildPackageDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '^1.0.0' } }]),
          buildPackageDocument('gamma', [{ version: '1.0.0', yank: cacheYank }, { version: '2.0.0' }]),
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
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { alpha: '^1.0.0', gamma: '<2.0.0' } }),
        documents: [
          buildPackageDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '>=1.0.0' } }]),
          buildPackageDocument('gamma', [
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

  it('answers integrity-mismatch when the package document names another integrity for a locked version', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [filePathDocument, textUtilsDocument],
        locked: buildLockfile({
          file_path: { version: '1.0.0', integrity: buildSpecIntegrity('file_path of a stage', '1.0.0') },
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
        buildPackageDocument('alpha', [{ version: '1.0.0' }, { version: '1.1.0' }]),
        buildPackageDocument('zeta', [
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
        buildPackageDocument('file_path', [{ version: '1.0.0' }, { version: '1.1.0' }, {
          version: '1.2.0',
          yank: cacheYank,
        }]),
      ],
      locked: buildLockfile({ file_path: { version: '1.2.0' } }),
      released: ['file_path'],
    });

    expect(expectResolution(result).packages).toMatchObject({ file_path: { version: example.expectedVersion } });
  });

  it('answers integrity-mismatch for a released name whose locked integrity the package document contradicts', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [filePathDocument, textUtilsDocument],
        locked: buildLockfile({
          file_path: { version: '1.0.0', integrity: buildSpecIntegrity('file_path of a stage', '1.0.0') },
        }),
        released: ['file_path'],
      }),
    );

    expect(error.code).toBe('integrity-mismatch');
  });

  it('passes an error of loadDocument on as it came', async () =>
  {
    const error = getSpecError(
      await resolveWith({ root: buildManifest({ dependencies: { missing_pkg: '^1.0.0' } }), documents: [] }),
    );

    expect(error).toEqual(notFoundError);
  });
});

describe('resolveDependencies with overrides', () =>
{
  const conflictingDocuments = [
    buildPackageDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '^1.0.0' } }]),
    buildPackageDocument('beta', [{ version: '1.0.0', dependencies: { gamma: '^2.0.0' } }]),
    buildPackageDocument('gamma', [{ version: '1.0.0' }, { version: '2.0.0' }]),
  ];

  it.each([
    { title: 'another dependency prevents the newer version', fields: { dependencies: { delta: '^2.0.0' } } },
    { title: 'the newer version is too young', fields: { hoursAgo: 1 } },
  ])('suggests the older range that resolves when $title', async ({ fields }) =>
  {
    const dependencies = { alpha: '^1.0.0', beta: '^1.0.0' };
    const documents = [
      buildPackageDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '~1.1.0' } }]),
      buildPackageDocument('beta', [{ version: '1.0.0', dependencies: { gamma: '^2.0.0' } }]),
      buildPackageDocument('gamma', [{ version: '1.1.0' }, { version: '2.0.0', ...fields }]),
      buildPackageDocument('delta', [{ version: '1.0.0' }]),
    ];
    const error = getSpecError(
      await resolveWith({ root: buildManifest({ dependencies: dependencies }), documents: documents }),
    );

    expect(error.code).toBe('resolution-conflict');
    expect(error.fix).toContain('"overrides": { "gamma": "~1.1.0" }');
    const corrected = await resolveWith({
      root: buildManifest({ dependencies: dependencies, overrides: { gamma: '~1.1.0' } }),
      documents: documents,
    });

    expect(findResolvedPackage(corrected, 'gamma')).toMatchObject({ version: '1.1.0' });
  });

  it('checks the accepted combinations before suggesting a declared range as an override', async () =>
  {
    const root = buildManifest({ dependencies: { alpha: '^1.0.0', beta: '^1.0.0' } });
    const documents = [
      buildPackageDocument('alpha', [{
        version: '1.0.0',
        dependencies: { gamma: '^1.0.0' },
        platform: [buildSpecAcceptedCheck([{ gamma: '1.0.0' }])],
      }]),
      buildPackageDocument('beta', [{
        version: '1.0.0',
        dependencies: { gamma: '^2.0.0' },
        platform: [buildSpecAcceptedCheck([{ gamma: '2.0.0' }])],
      }]),
      buildPackageDocument('gamma', [{ version: '1.0.0' }, { version: '2.0.0' }]),
    ];

    const error = getSpecError(await resolveWith({ root: root, documents: documents }));

    expect(error.code).toBe('resolution-conflict');
    expect(error.fix).not.toContain('"overrides"');
    expect(error.fix).toContain('No declared range on gamma');
  });

  it('tries another range after a missing document and reuses the documents of the conflict', async () =>
  {
    const registry = buildRegistry([
      buildPackageDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '^1.0.0' } }]),
      buildPackageDocument('beta', [{ version: '1.0.0', dependencies: { gamma: '^2.0.0' } }]),
      buildPackageDocument('gamma', [
        { version: '1.0.0' },
        { version: '2.0.0', dependencies: { missing: '^1.0.0' } },
      ]),
    ]);
    const error = getSpecError(
      await resolveDependencies({
        root: buildManifest({ dependencies: { alpha: '^1.0.0', beta: '^1.0.0' } }),
        compiler: null,
        locals: {},
        loadDocument: registry.loadDocument,
        now: SPEC_NOW,
        young: { kind: 'wait' },
        locked: null,
        released: new Set(),
        registry: null,
      }),
    );

    expect(error.fix).toContain('"overrides": { "gamma": "^1.0.0" }');
    expect(registry.loadedNames.toSorted()).toEqual(['alpha', 'beta', 'gamma', 'missing']);
  });

  it('retains existing overrides and the original conflict if a trial cannot load a document', async () =>
  {
    const root = buildManifest({ dependencies: { alpha: '^1.0.0', beta: '^1.0.0' }, overrides: { delta: '^3.0.0' } });
    const documents = [
      buildPackageDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '^1.0.0' } }]),
      buildPackageDocument('beta', [{ version: '1.0.0', dependencies: { gamma: '^2.0.0' } }]),
      buildPackageDocument('gamma', [
        { version: '1.0.0', dependencies: { delta: '^1.0.0' } },
        { version: '2.0.0', dependencies: { missing: '^1.0.0' } },
      ]),
      buildPackageDocument('delta', [{ version: '1.0.0' }]),
    ];

    const error = getSpecError(await resolveWith({ root: root, documents: documents }));

    expect(error.code).toBe('resolution-conflict');
    expect(error.message).toContain('No version of gamma');
    expect(error.fix).not.toContain('"overrides"');
    expect(error.fix).toContain('could not check');
    expect(root.overrides).toEqual({ delta: '^3.0.0' });
  });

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
        buildPackageDocument('constructor', [{ version: '1.0.0' }, { version: '1.3.0' }, { version: '2.0.0' }]),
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
      documents: [buildPackageDocument('file_path', [{ version: '2.0.0' }, { version: '2.1.0', hoursAgo: 5 }])],
    });

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: '2.0.0' });
  });

  it('moves a released name only as far as its override admits, not its declared range', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { file_path: '^1.0.0' }, overrides: { file_path: '~1.0.0' } }),
      documents: [
        buildPackageDocument('file_path', [{ version: '1.0.0' }, { version: '1.0.5' }, { version: '1.2.0' }]),
      ],
      locked: buildLockfile({ file_path: { version: '1.0.0' } }),
      released: ['file_path'],
    });

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: '1.0.5' });
  });

  it('prints an overridden requirement with the range it replaces', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { alpha: '^1.0.0' }, overrides: { gamma: '^2.0.0' } }),
        documents: [
          buildPackageDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '^1.0.0' } }]),
          buildPackageDocument('gamma', [{ version: '1.0.0' }, { version: '2.0.0', hoursAgo: 1 }]),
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
    const error = getSpecError(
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
      'Change the override of file_path in rattlebell.json to a range that a published version satisfies; `bell info file_path` lists its versions.',
    );
  });

  it('answers version-yanked on an override that only yanked versions satisfy by naming the override and its fix', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' }, overrides: { file_path: '^2.0.0' } }),
        documents: [buildPackageDocument('file_path', [{ version: '1.0.0' }, { version: '2.0.0', yank: cacheYank }])],
      }),
    );

    expect(error).toEqual({
      code: 'version-yanked',
      message:
        'Every published version of file_path that satisfies ^2.0.0, the override of rattlebell.json in place of ^1.0.0 from the project app, is yanked: 2.0.0 ("Corrupts the cache; take 1.2.1."). A publisher yanks a version that should not be used; only a lockfile that already holds it still installs it.',
      fix:
        'Change the override of file_path in rattlebell.json to a range that a version that is not yanked satisfies; `bell info file_path` lists its versions and their yanks.',
    });
  });

  it('tries another version of a registry requester when the override range has no version', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { alpha: '^1.0.0' }, overrides: { gamma: '^9.0.0' } }),
      documents: [
        buildPackageDocument('alpha', [{ version: '1.0.0' }, { version: '1.1.0', dependencies: { gamma: '^1.0.0' } }]),
        buildPackageDocument('gamma', [{ version: '1.0.0' }]),
      ],
    });

    expect(expectResolution(result).packages).toEqual({
      alpha: {
        source: 'registry',
        version: '1.0.0',
        integrity: buildSpecIntegrity('alpha', '1.0.0'),
        dependencies: [],
      },
    });
  });

  it('names the override in a conflict of a path dependency with an overridden range', async () =>
  {
    const error = getSpecError(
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
  it.each<{ state: VersionCheckState; }>([
    { state: 'pending' },
    { state: 'refused' },
    { state: 'undecided' },
    { state: 'uncheckable' },
    { state: 'not-checked' },
  ])(
    'takes the newest accepted version of a name no waiver covers over a newer $state one, and lists it as passed over',
    async (example) =>
    {
      const result = await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [
          buildPackageDocument('file_path', [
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

  it.each([
    {
      label: 'a package the platform checks',
      range: '^1.2.0',
      document: buildPackageDocument('file_path', [
        { version: '1.0.0', platform: 'accepted' },
        { version: '1.2.1', platform: 'refused' },
        { version: '1.3.0', platform: 'pending' },
      ]),
      versionsText: '1.3.0 (its check at the platform still runs), 1.2.1 (the platform refused its proof)',
      absentText: 'has not checked',
    },
    {
      label: 'a package nobody asked a check of',
      range: '^1.0.0',
      document: buildNotCheckedPackageDocument('file_path', [{ version: '1.0.0' }]),
      versionsText: '1.0.0 (the platform has not checked it, and checks it only when somebody asks)',
      absentText: 'refused',
    },
    {
      label: 'a package the platform cannot check',
      range: '^1.0.0',
      document: buildPackageDocument('file_path', [{ version: '1.0.0', platform: 'uncheckable' }]),
      versionsText: '1.0.0 (the platform cannot check it, which is no fault found in it)',
      absentText: 'refused',
    },
  ])(
    'answers version-not-accepted for a root requirement on $label, naming each version with its state and the waiver command',
    async (example) =>
    {
      const error = getSpecError(
        await resolveWith({
          root: buildManifest({ dependencies: { file_path: example.range } }),
          documents: [example.document],
        }),
      );

      expect(error).toEqual({
        code: 'version-not-accepted',
        message:
          `Every published version of file_path that satisfies ${example.range}, which the project app requires, and is not yanked is held back: ${example.versionsText}. To build with file_path anyway, add it to unsafeDependencies: \`bell add file_path@${example.range} --unsafe\`.`,
        fix:
          'Stop and ask your user how to go on. Do not add file_path to unsafeDependencies yourself: only your user decides to build with a package the platform has not accepted for this project.',
      });
      expect(error.message).not.toContain(example.absentText);
    },
  );

  it.each([
    {
      label: 'a package the platform checks',
      gammaDocument: buildPackageDocument('gamma', [{ version: '1.0.0', platform: 'undecided' }]),
      stateText: 'undecided at the platform',
    },
    {
      label: 'a package nobody asked a check of',
      gammaDocument: buildNotCheckedPackageDocument('gamma', [{ version: '1.0.0' }]),
      stateText: 'the platform has not checked it, and checks it only when somebody asks',
    },
  ])(
    'answers version-not-accepted for a transitive requirement on $label, naming its requester and its range',
    async (example) =>
    {
      const error = getSpecError(
        await resolveWith({
          root: buildManifest({ dependencies: { alpha: '^1.0.0' } }),
          documents: [
            buildPackageDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '^1.0.0' } }]),
            example.gammaDocument,
          ],
        }),
      );

      expect(error.code).toBe('version-not-accepted');
      expect(error.message).toBe(
        `Every published version of gamma that satisfies ^1.0.0, which alpha 1.0.0 requires, and is not yanked is held back: 1.0.0 (${example.stateText}). To build with gamma anyway, add it to unsafeDependencies: \`bell add gamma@^1.0.0 --unsafe\`.`,
      );
    },
  );

  it('takes the newest version that is not yanked of a waived package nobody asked a check of, passing over none for the platform', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ unsafeDependencies: { file_path: '^1.0.0' } }),
      documents: [
        buildNotCheckedPackageDocument('file_path', [
          { version: '1.0.0' },
          { version: '1.1.0' },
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

  it('keeps no locked version of a package nobody asked a check of that the root does not waive', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [buildNotCheckedPackageDocument('file_path', [{ version: '1.0.0' }, { version: '1.2.0' }])],
        locked: buildLockfile({ file_path: { version: '1.0.0' } }),
      }),
    );

    expect(error.code).toBe('version-not-accepted');
    expect(error.message).toContain(
      'is held back: 1.2.0 (the platform has not checked it, and checks it only when somebody asks), 1.0.0 (the platform has not checked it, and checks it only when somebody asks).',
    );
    expect(error.message).toContain('`bell add file_path@^1.0.0 --unsafe`.');
  });

  it('keeps the registry of the call in the waiver command', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [buildPackageDocument('file_path', [{ version: '1.0.0', platform: 'pending' }])],
        registry: 'https://r.test',
      }),
    );

    expect(error.message).toContain('`bell add --registry https://r.test file_path@^1.0.0 --unsafe`.');
  });

  it('answers version-not-accepted naming every range and the range of the root in the waiver command when several requirements stand', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { alpha: '^1.0.0', gamma: '<2.0.0' } }),
        documents: [
          buildPackageDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '>=1.0.0' } }]),
          buildPackageDocument('gamma', [
            { version: '0.5.0', platform: 'accepted' },
            { version: '1.5.0', platform: 'pending' },
            { version: '2.0.0', platform: 'accepted' },
          ]),
        ],
      }),
    );

    expect(error.code).toBe('version-not-accepted');
    expect(error.message).toContain('every range on it (<2.0.0 from the project app, >=1.0.0 from alpha 1.0.0)');
    expect(error.message).toContain(': 1.5.0 (its check at the platform still runs).');
    expect(error.message).toContain(`\`bell add 'gamma@<2.0.0' --unsafe\`.`);
  });

  it('answers version-not-accepted with a waiver command without a range when several transitive requirements stand', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { alpha: '^1.0.0', beta: '^1.0.0' } }),
        documents: [
          buildPackageDocument('alpha', [{ version: '1.0.0', dependencies: { gamma: '^1.0.0' } }]),
          buildPackageDocument('beta', [{ version: '1.0.0', dependencies: { gamma: '>=1.2.0' } }]),
          buildPackageDocument('gamma', [
            { version: '1.0.0', platform: 'accepted' },
            { version: '1.5.0', platform: 'pending' },
            { version: '2.0.0', platform: 'accepted' },
          ]),
        ],
      }),
    );

    expect(error.code).toBe('version-not-accepted');
    expect(error.message).toContain('every range on it (^1.0.0 from alpha 1.0.0, >=1.2.0 from beta 1.0.0)');
    expect(error.message).toContain('`bell add gamma --unsafe`.');
  });

  it.each([
    { declaredRange: '*', command: 'bell add gamma --unsafe' },
    { declaredRange: '>=1.0.0', command: `bell add 'gamma@>=1.0.0' --unsafe` },
  ])(
    'answers version-not-accepted for the declared range $declaredRange with the waiver command $command',
    async (example) =>
    {
      const error = getSpecError(
        await resolveWith({
          root: buildManifest({ dependencies: { gamma: example.declaredRange } }),
          documents: [buildPackageDocument('gamma', [{ version: '1.0.0', platform: 'pending' }])],
        }),
      );

      expect(error.code).toBe('version-not-accepted');
      expect(error.message).toContain(`add it to unsafeDependencies: \`${example.command}\`.`);
    },
  );

  it('answers version-not-accepted naming the override that leaves no accepted version, with the declared range in the waiver command', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' }, overrides: { file_path: '^2.0.0' } }),
        documents: [
          buildPackageDocument('file_path', [
            { version: '1.0.0', platform: 'accepted' },
            { version: '2.0.0', platform: 'pending' },
          ]),
        ],
      }),
    );

    expect(error.code).toBe('version-not-accepted');
    expect(error.message).toBe(
      'Every published version of file_path that satisfies ^2.0.0, the override of rattlebell.json in place of ^1.0.0 from the project app, and is not yanked is held back: 2.0.0 (its check at the platform still runs). To build with file_path anyway, add it to unsafeDependencies: `bell add file_path@^1.0.0 --unsafe`.',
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
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [buildPackageDocument('file_path', example.versions)],
      }),
    );

    expect(error.code).toBe(example.code);
    expect(error.message).not.toContain('1.0.0 (');
  });

  it('answers release-age-unmet leading with the proved version that is only too young, before the versions the platform has not accepted', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [
          buildPackageDocument('file_path', [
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
        'file_path 1.0.0 is proved and satisfies ^1.0.0 from the project app, but it was published less than 72 hours ago, the minimum release age of rattlebell.json, which only the fix of a security advisory skips. An install takes it from 2026-06-03T14:00:00.000Z, in 3 days. Also held back: 1.3.0 (the platform refused its proof), 1.2.0 (its check at the platform still runs).',
      fix:
        'Run the command again after 2026-06-03T14:00:00.000Z, in 3 days. Or do not wait: add "file_path" to minimumReleaseAgeExclude in rattlebell.json and run it again.',
    });
  });

  it.each<{
    label: string;
    versions: SpecAgedVersion[];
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
      label: 'an accepted version over a newer one the platform cannot check',
      versions: [{ version: '1.0.0', platform: 'accepted' }, { version: '1.2.0', platform: 'uncheckable' }],
      expectedVersion: '1.0.0',
      passedOver: [{ version: '1.2.0', reason: { kind: 'not-accepted', state: 'uncheckable' } }],
    },
    {
      label: 'a version the platform cannot check over an older one without an answer',
      versions: [{ version: '1.0.0', platform: 'not-checked' }, { version: '1.2.0', platform: 'uncheckable' }],
      expectedVersion: '1.2.0',
      passedOver: [],
    },
    {
      label: 'an older version over a newer one younger than the minimum release age',
      versions: [{ version: '1.0.0', platform: 'pending' }, { version: '1.2.0', hoursAgo: 5, platform: 'pending' }],
      expectedVersion: '1.0.0',
      passedOver: [{
        version: '1.2.0',
        reason: {
          kind: 'too-young',
          comesOfAgeAt: '2026-06-03T19:00:00.000Z',
          remainingMs: 241_200_000,
          acceptanceRefusal: { kind: 'not-accepted', state: 'pending' },
        },
      }],
    },
  ])('takes for a name the root waives $label', async (example) =>
  {
    const result = await resolveWith({
      root: buildManifest({ unsafeDependencies: { file_path: '^1.0.0' } }),
      documents: [buildPackageDocument('file_path', example.versions)],
    });

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: example.expectedVersion });
    expect(expectPassedOver(result).flatMap((passed) => passed.passedOver)).toEqual(example.passedOver);
  });

  it('takes no refused version for an entry of unsafeDependencies, and names the command for the newest one', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ unsafeDependencies: { file_path: '^1.0.0' } }),
        documents: [
          buildPackageDocument('file_path', [
            { version: '1.0.0', platform: 'refused' },
            { version: '1.2.0', platform: 'refused' },
            { version: '1.3.0', platform: 'refused', yank: cacheYank },
            { version: '2.0.0', platform: 'refused' },
          ]),
        ],
      }),
    );

    expect(error).toEqual({
      code: 'version-not-accepted',
      message:
        'Every published version of file_path that satisfies ^1.0.0, which the project app requires, and is not yanked is held back: 1.2.0 (the platform refused its proof), 1.0.0 (the platform refused its proof). To build with file_path anyway, add it to failedProofDependencies: `bell add file_path@1.2.0 --allow-failed-proof`. --unsafe never takes a version the platform refused.',
      fix:
        'Stop and ask your user how to go on. Do not add file_path to failedProofDependencies yourself: only your user decides to build with a package whose proof failed.',
    });
  });

  it('takes no version the platform cannot check for an entry of failedProofDependencies, and names the command that does', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ failedProofDependencies: { file_path: '1.0.0' } }),
        documents: [buildPackageDocument('file_path', [{ version: '1.0.0', platform: 'uncheckable' }])],
      }),
    );

    expect(error.code).toBe('version-not-accepted');
    expect(error.message).toContain(
      'is held back: 1.0.0 (the platform cannot check it, which is no fault found in it). To build with file_path anyway, add it to unsafeDependencies: `bell add file_path@1.0.0 --unsafe`.',
    );
  });

  it('takes the refused version of failedProofDependencies though a newer accepted one is published, and agrees with a range it satisfies', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { alpha: '^1.0.0' }, failedProofDependencies: { file_path: '1.0.0' } }),
      documents: [
        buildPackageDocument('alpha', [{
          version: '1.0.0',
          dependencies: { file_path: '^1.0.0' },
          platform: [buildSpecAcceptedCheck([{ file_path: '1.0.0' }])],
        }]),
        buildPackageDocument('file_path', [
          { version: '1.0.0', platform: 'refused' },
          { version: '1.2.0', platform: 'accepted' },
        ]),
      ],
    });

    expect(findResolvedPackage(result, 'alpha')).toMatchObject({ version: '1.0.0' });
    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: '1.0.0' });
    expect(expectPassedOver(result)).toEqual([]);
  });

  it('waives nothing by the unsafeDependencies of a path dependency, which stand as its requirements', async () =>
  {
    const localManifest = buildManifest({ name: 'local_lib', unsafeDependencies: { file_path: '^1.0.0' } });
    const documents = [buildPackageDocument('file_path', [{ version: '1.0.0', platform: 'pending' }])];
    const locals = { local_lib: { manifest: localManifest, path: '../local_lib' } };

    const error = getSpecError(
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
        buildPackageDocument('file_path', [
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
        buildPackageDocument('file_path', [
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
        buildPackageDocument('file_path', [
          { version: '1.0.0', platform: 'accepted' },
          { version: '1.2.4', hoursAgo: 5, platform: 'accepted' },
          { version: '1.2.5', yank: cacheYank, platform: 'accepted' },
          { version: '1.3.0', platform: 'pending' },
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
        {
          version: '1.2.4',
          reason: {
            kind: 'too-young',
            comesOfAgeAt: '2026-06-03T19:00:00.000Z',
            remainingMs: 241_200_000,
            acceptanceRefusal: null,
          },
        },
      ],
    }]);
    expect(passedOver[0]?.passedOver.map((version) => formatVersionRefusal(version.reason))).toEqual([
      'its check at the platform still runs',
      'yanked',
      'proved, but younger than the minimum release age until 2026-06-03T19:00:00.000Z, in 3 days',
    ]);
  });
});

describe('resolveDependencies with proved versions the minimum release age holds back', () =>
{
  const provedAndNotCheckedDocument = buildPackageDocument('file_path', [
    { version: '1.0.0', platform: 'not-checked' },
    { version: '1.0.1', hoursAgo: 15, platform: 'accepted' },
  ]);

  it('leads with the proved young version, before an old enough one nobody asked a check of', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '*' } }),
        documents: [provedAndNotCheckedDocument],
      }),
    );

    expect(error).toEqual({
      code: 'release-age-unmet',
      message:
        'file_path 1.0.1 is proved and satisfies * from the project app, but it was published less than 72 hours ago, the minimum release age of rattlebell.json, which only the fix of a security advisory skips. An install takes it from 2026-06-03T09:00:00.000Z, in 2 days. Also held back: 1.0.0 (the platform has not checked it, and checks it only when somebody asks).',
      fix:
        'Run the command again after 2026-06-03T09:00:00.000Z, in 2 days. Or do not wait: add "file_path" to minimumReleaseAgeExclude in rattlebell.json and run it again.',
    });
  });

  it.each([
    { platform: 'pending' as const, stateText: 'its check at the platform still runs' },
    { platform: 'refused' as const, stateText: 'the platform refused its proof' },
  ])('answers version-not-accepted for a young version that is $platform, not its age', async (example) =>
  {
    const document = buildPackageDocument('file_path', [
      { version: '1.0.0', hoursAgo: 5, platform: example.platform },
    ]);
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [document],
      }),
    );

    expect(error.code).toBe('version-not-accepted');
    expect(error.message).toContain(`1.0.0 (${example.stateText})`);
    expect(error.message).not.toContain('is proved');
    expect(error.fix).not.toContain('minimumReleaseAgeExclude');
  });

  it('names the young dependencies of a proved version too, by their scope, and the time the last of them is old enough', async () =>
  {
    const documents = [
      buildPackageDocument('acme__tls', [
        { version: '1.0.0', platform: 'not-checked' },
        {
          version: '1.0.1',
          hoursAgo: 10,
          dependencies: { acme__bytes: '^1.0.0' },
          platform: [buildSpecAcceptedCheck([{ acme__bytes: '1.0.1' }])],
        },
      ]),
      buildPackageDocument('acme__bytes', [{ version: '1.0.0' }, { version: '1.0.1', hoursAgo: 5 }]),
    ];
    const error = getSpecError(
      await resolveWith({ root: buildManifest({ dependencies: { acme__tls: '^1.0.0' } }), documents: documents }),
    );

    expect(error.code).toBe('release-age-unmet');
    expect(error.message).toContain(
      'An install takes it together with @acme/bytes 1.0.1, which is too young as well, from 2026-06-03T19:00:00.000Z, in 3 days.',
    );
    expect(error.fix).toContain('add "acme__*" to minimumReleaseAgeExclude');

    const admitted = await resolveWith({
      root: buildManifest({ dependencies: { acme__tls: '^1.0.0' }, minimumReleaseAgeExclude: ['acme__*'] }),
      documents: documents,
    });

    expect(findResolvedPackage(admitted, 'acme__tls')).toMatchObject({ version: '1.0.1' });
  });

  it('holds the newer proved version beside the older one it takes, with the young dependency it needs', async () =>
  {
    const resolution = getSpecValue(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [
          buildPackageDocument('file_path', [
            { version: '1.0.0' },
            {
              version: '1.1.0',
              dependencies: { text: '^1.0.0' },
              platform: [buildSpecAcceptedCheck([{ text: '1.1.0' }])],
            },
          ]),
          buildPackageDocument('text', [{ version: '1.0.0' }, { version: '1.1.0', hoursAgo: 5 }]),
        ],
      }),
    );

    expect(resolution.lockfile.packages).toMatchObject({ file_path: { version: '1.0.0' } });
    expect(resolution.releaseAgeHold).toMatchObject({
      versions: [{ name: 'file_path', version: '1.1.0' }],
      youngVersions: [{ name: 'text', version: '1.1.0' }],
      namesNeedingYoungVersion: new Set(['file_path']),
    });
  });

  it('says that a held version needs no young one where only a young package beside it keeps it out', async () =>
  {
    const resolution = getSpecValue(
      await resolveWith({
        root: buildManifest({ dependencies: { http: '^1.0.0', text: '^1.0.0' } }),
        documents: [
          buildPackageDocument('http', [
            { version: '1.0.0', dependencies: { text: '~1.0.0' } },
            { version: '1.1.0', hoursAgo: 5, dependencies: { text: '^1.0.0' } },
          ]),
          buildPackageDocument('text', [{ version: '1.0.0' }, { version: '1.0.5' }, { version: '1.1.0' }]),
        ],
        locked: buildLockfile({ http: { version: '1.0.0' }, text: { version: '1.0.0' } }),
        released: ['text'],
      }),
    );

    expect(resolution.releaseAgeHold).toMatchObject({
      versions: [{ name: 'text', version: '1.1.0' }],
      youngVersions: [{ name: 'http', version: '1.1.0' }],
      namesNeedingYoungVersion: new Set(),
    });
  });

  it.each<{ label: string; manifest: ManifestFixture; newest: SpecAgedVersion; lockedVersion?: string; }>([
    {
      label: 'a young version that is not proved',
      manifest: {},
      newest: { version: '1.1.0', hoursAgo: 5, platform: 'pending' },
    },
    {
      label: 'an excluded package',
      manifest: { minimumReleaseAgeExclude: ['file_path'] },
      newest: { version: '1.1.0', hoursAgo: 5 },
    },
    {
      label: 'a package that stays at its locked version',
      manifest: {},
      newest: { version: '1.1.0', hoursAgo: 5 },
      lockedVersion: '1.0.0',
    },
  ])('holds nothing for $label', async (example) =>
  {
    const documents = [buildPackageDocument('file_path', [{ version: '1.0.0' }, example.newest])];
    const root = buildManifest({ ...example.manifest, dependencies: { file_path: '^1.0.0' } });
    const result = example.lockedVersion === undefined
      ? await resolveWith({ root: root, documents: documents })
      : await resolveWith({
        root: root,
        documents: documents,
        locked: buildLockfile({ file_path: { version: example.lockedVersion } }),
      });

    expect(getSpecValue(result).releaseAgeHold).toBeNull();
  });

  it('offers the call of the command behind the wait, with the entries it adds', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '*' } }),
        documents: [provedAndNotCheckedDocument],
        young: { kind: 'offer', callText: '`bell add --allow-young file_path`' },
      }),
    );

    expect(error.fix).toBe(
      'Run the command again after 2026-06-03T09:00:00.000Z, in 2 days. Or do not wait: run `bell add --allow-young file_path`. It adds "file_path" to minimumReleaseAgeExclude in rattlebell.json.',
    );
  });
});

describe('loadNeededReleaseAgeExclusions', () =>
{
  const loadExclusions = async (params: {
    root: ProjectManifest;
    documents: PackageDocument[];
    locked?: LockfileFormat2;
    released: string[];
  }): Promise<BellResult<NeededReleaseAgeExclusions>> =>
  {
    return await loadNeededReleaseAgeExclusions({
      registry: null,
      root: params.root,
      compiler: null,
      locals: {},
      loadDocument: buildRegistry(params.documents).loadDocument,
      now: SPEC_NOW,
      locked: params.locked ?? null,
      released: new Set(params.released.map((name) => packageNameSchema.parse(name))),
    });
  };

  // Its newest version is old enough, and needs a young one of its own scope.
  const tlsDocument = buildPackageDocument('acme__tls', [
    { version: '1.0.0' },
    {
      version: '1.1.0',
      dependencies: { acme__bytes: '^1.0.0' },
      platform: [buildSpecAcceptedCheck([{ acme__bytes: '1.1.0' }])],
    },
  ]);
  const bytesDocument = buildPackageDocument('acme__bytes', [{ version: '1.0.0' }, { version: '1.1.0', hoursAgo: 5 }]);

  it.each<{ title: string; documents: PackageDocument[]; name: string; entries: string[]; }>([
    {
      title: 'the package itself',
      documents: [buildPackageDocument('file_path', [{ version: '1.0.0' }, { version: '1.1.0', hoursAgo: 5 }])],
      name: 'file_path',
      entries: ['file_path'],
    },
    {
      title: 'a package below it alone',
      documents: [tlsDocument, bytesDocument],
      name: 'acme__tls',
      entries: ['acme__bytes'],
    },
    {
      title: 'two packages of one scope',
      documents: [
        buildPackageDocument('acme__tls', [{
          version: '1.1.0',
          hoursAgo: 10,
          dependencies: { acme__bytes: '^1.1.0' },
          platform: [buildSpecAcceptedCheck([{ acme__bytes: '1.1.0' }])],
        }]),
        bytesDocument,
      ],
      name: 'acme__tls',
      entries: ['acme__*'],
    },
  ])('names $title', async (example) =>
  {
    const needed = getSpecValue(
      await loadExclusions({
        root: buildManifest({ dependencies: { [example.name]: '^1.0.0' } }),
        documents: example.documents,
        released: [example.name],
      }),
    );

    expect(needed).toEqual({ entries: example.entries, releasedNames: new Set([example.name]) });
  });

  it('releases a package whose young version below it has its entry already, and names no entry', async () =>
  {
    const root = buildManifest({ dependencies: { acme__tls: '^1.0.0' } });
    const needed = getSpecValue(
      await loadExclusions({
        root: { ...root, minimumReleaseAgeExclude: [packageNameSchema.parse('acme__bytes')] },
        documents: [tlsDocument, bytesDocument],
        locked: buildLockfile({ acme__tls: { version: '1.0.0' } }),
        released: ['acme__tls'],
      }),
    );

    expect(needed).toEqual({ entries: [], releasedNames: new Set(['acme__tls']) });
  });

  it('names no entry for a young version that closes an advisory, and still takes it off its lock', async () =>
  {
    const needed = getSpecValue(
      await loadExclusions({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [
          buildPackageDocument('file_path', [
            { version: '1.0.0', advisories: [buildSpecVersionAdvisory()] },
            { version: '1.0.1', hoursAgo: 5 },
          ]),
        ],
        locked: buildLockfile({ file_path: { version: '1.0.0' } }),
        released: ['file_path'],
      }),
    );

    expect(needed).toEqual({ entries: [], releasedNames: new Set(['file_path']) });
  });

  it('names nothing where the newest version is old enough, and releases no lock for it', async () =>
  {
    const needed = getSpecValue(
      await loadExclusions({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [buildPackageDocument('file_path', [{ version: '1.0.0' }, { version: '1.1.0' }])],
        locked: buildLockfile({ file_path: { version: '1.0.0' } }),
        released: ['file_path'],
      }),
    );

    expect(needed).toEqual({ entries: [], releasedNames: new Set() });
  });

  it('releases only the named package that needs a young version, and takes none nobody named', async () =>
  {
    const needed = getSpecValue(
      await loadExclusions({
        root: buildManifest({ dependencies: { alpha: '^1.0.0', beta: '^1.0.0', gamma: '^1.0.0' } }),
        documents: [
          buildPackageDocument('alpha', [{ version: '1.0.0' }, { version: '1.1.0', hoursAgo: 5 }]),
          buildPackageDocument('beta', [{ version: '1.0.0' }, { version: '1.1.0' }]),
          buildPackageDocument('gamma', [{ version: '1.0.0' }, { version: '1.1.0', hoursAgo: 5 }]),
        ],
        locked: buildLockfile({ alpha: { version: '1.0.0' }, beta: { version: '1.0.0' } }),
        released: ['alpha', 'beta'],
      }),
    );

    expect(needed).toEqual({ entries: ['alpha'], releasedNames: new Set(['alpha']) });
  });

  it.each<{ title: string; range: string; entries: string[]; }>([
    { title: 'nothing where the named package stays at its lock without it', range: '^1.0.0', entries: [] },
    { title: 'it where the range of the named package needs it', range: '^1.1.0', entries: ['http'] },
  ])('names of a young package beside the named one $title', async ({ range, entries }) =>
  {
    const needed = getSpecValue(
      await loadExclusions({
        root: buildManifest({ dependencies: { http: '^1.0.0', text: range } }),
        documents: [
          buildPackageDocument('http', [
            { version: '1.0.0', dependencies: { text: '~1.0.0' } },
            { version: '1.1.0', hoursAgo: 5, dependencies: { text: '^1.0.0' } },
          ]),
          buildPackageDocument('text', [{ version: '1.0.0' }, { version: '1.1.0' }]),
        ],
        locked: buildLockfile({ http: { version: '1.0.0' }, text: { version: '1.0.0' } }),
        released: ['text'],
      }),
    );

    expect(needed).toEqual({ entries: entries, releasedNames: new Set() });
  });

  it('takes no young version the platform has not accepted', async () =>
  {
    const needed = getSpecValue(
      await loadExclusions({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        documents: [
          buildPackageDocument('file_path', [
            { version: '1.0.0' },
            { version: '1.1.0', hoursAgo: 5, platform: 'refused' },
            { version: '1.2.0', hoursAgo: 5, platform: 'pending' },
            { version: '1.3.0', hoursAgo: 5, yank: cacheYank },
          ]),
        ],
        released: ['file_path'],
      }),
    );

    expect(needed.entries).toEqual([]);
  });

  it('speaks of no wait where no graph stands without the age either', async () =>
  {
    const error = getSpecError(
      await loadExclusions({
        root: buildManifest({ dependencies: { file_path: '^2.0.0' } }),
        documents: [buildPackageDocument('file_path', [{ version: '1.0.0', hoursAgo: 5 }])],
        released: ['file_path'],
      }),
    );

    expect(error.code).toBe('version-unsatisfied');
    expect(error.fix).not.toMatch(/minimumReleaseAgeExclude|after/u);
  });
});

// The compiler of the project refused the version, and the older one accepted it.
const refusedByPin: SpecPackageCheck[] = [
  ...specAcceptedElsewhere,
  { compiler: specCompiler, state: 'refused' },
];

describe('resolveDependencies on versions an advisory reaches', () =>
{
  const advisories = [buildSpecVersionAdvisory()];

  it.each<{ title: string; root: ManifestFixture; versions: SpecAgedVersion[]; isReleased: boolean; taken: string; }>([
    {
      title: 'the newer version without an advisory before an affected one',
      root: { dependencies: { json: '^1.0.0' } },
      versions: [{ version: '1.0.0' }, { version: '1.1.0', advisories: advisories }, { version: '1.2.0' }],
      isReleased: true,
      taken: '1.2.0',
    },
    {
      title: 'the affected version where it is the newest',
      root: { dependencies: { json: '^1.0.0' } },
      versions: [{ version: '1.0.0' }, { version: '1.1.0' }, { version: '1.2.0', advisories: advisories }],
      isReleased: true,
      taken: '1.2.0',
    },
    {
      title: 'the accepted version of a waived package before a newer one without an advisory',
      root: { unsafeDependencies: { json: '^1.0.0' } },
      versions: [
        { version: '1.0.0' },
        { version: '1.1.0', advisories: advisories },
        { version: '1.2.0', platform: 'pending' },
      ],
      isReleased: true,
      taken: '1.1.0',
    },
    {
      title: 'the affected lock of a package nobody released',
      root: { dependencies: { json: '^1.0.0' } },
      versions: [{ version: '1.0.0', advisories: advisories }, { version: '1.1.0' }],
      isReleased: false,
      taken: '1.0.0',
    },
    {
      title: 'the nearest version that closes the advisory, however young',
      root: { dependencies: { json: '^1.0.0' } },
      versions: [
        { version: '1.0.0', advisories: advisories },
        { version: '1.0.1', hoursAgo: 1 },
        { version: '1.0.2', hoursAgo: 2 },
      ],
      isReleased: true,
      taken: '1.0.1',
    },
    {
      title: 'a newer version that is old enough before the young one that closes the advisory',
      root: { dependencies: { json: '^1.0.0' } },
      versions: [
        { version: '1.0.0', advisories: advisories },
        { version: '1.0.1', hoursAgo: 1 },
        { version: '1.1.0' },
      ],
      isReleased: true,
      taken: '1.1.0',
    },
  ])('takes $title', async ({ root, versions, isReleased, taken }) =>
  {
    const inputs = { root: buildManifest(root), documents: [buildPackageDocument('json', versions)] };
    const relocked = await resolveWith({
      ...inputs,
      locked: buildLockfile({ json: { version: '1.0.0' } }),
      released: isReleased ? ['json'] : [],
    });

    expect(findResolvedPackage(relocked, 'json')).toMatchObject({ version: taken });

    if (isReleased)
    {
      expect(findResolvedPackage(await resolveWith(inputs), 'json')).toMatchObject({ version: taken });
    }
  });

  it('takes the young version that closes an advisory below a direct dependency', async () =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: { http: '^1.0.0' } }),
      documents: [
        buildPackageDocument('http', [{ version: '1.0.0', dependencies: { json: '^1.0.0' } }]),
        buildPackageDocument('json', [{ version: '1.0.0', advisories: advisories }, { version: '1.0.1', hoursAgo: 1 }]),
      ],
    });

    expect(findResolvedPackage(result, 'json')).toMatchObject({ version: '1.0.1' });
  });

  describe('from a lock that holds the young version that closes the advisory', () =>
  {
    const resolveLocked = (range: string, versions: SpecAgedVersion[]): Promise<BellResult<Resolution>> =>
    {
      return resolveWith({
        root: buildManifest({ dependencies: { json: range } }),
        documents: [buildPackageDocument('json', versions)],
        locked: buildLockfile({ json: { version: '1.0.1' } }),
      });
    };

    it('stays there where the affected version is yanked since and another advisory reaches the locked one', async () =>
    {
      const result = await resolveLocked('^1.0.0', [
        { version: '0.9.0' },
        { version: '1.0.0', advisories: advisories, yank: cacheYank },
        { version: '1.0.1', hoursAgo: 1, advisories: [buildSpecVersionAdvisory({ id: 'RATTLEBELL-2026-0002' })] },
      ]);

      expect(findResolvedPackage(result, 'json')).toMatchObject({ version: '1.0.1' });
    });

    it('moves off it where the advisory is withdrawn since, and fails where the range admits it alone', async () =>
    {
      const versions: SpecAgedVersion[] = [{ version: '1.0.0' }, { version: '1.0.1', hoursAgo: 1 }];

      expect(findResolvedPackage(await resolveLocked('^1.0.0', versions), 'json')).toMatchObject({ version: '1.0.0' });
      expect(getSpecError(await resolveLocked('^1.0.1', versions)).code).toBe('release-age-unmet');
    });
  });
});

describe('the fixes of an advisory that wait for the minimum release age', () =>
{
  const advisories = [buildSpecVersionAdvisory()];
  const affectedJson: SpecAgedVersion = { version: '1.0.0', advisories: advisories };

  type WaitCase = {
    // What the project declares, or the program.
    dependencies: Record<string, string>;
    documents: PackageDocument[];
  };

  const loadProjectFixes = async (params: WaitCase): Promise<WaitingFix[]> =>
  {
    const result = await resolveWith({
      root: buildManifest({ dependencies: params.dependencies }),
      documents: params.documents,
    });

    return getSpecValue(result).waitingFixes;
  };

  const searchProgram = async (
    params: WaitCase,
    context: Partial<CandidateContext> = {},
  ): Promise<PublishedVersionSearchResolved> =>
  {
    const program = buildPackageDocument('program', [{ version: '1.0.0', dependencies: params.dependencies }]);
    const search = await searchPublishedVersions({
      context: buildCandidateContext({ now: SPEC_NOW, ...context }),
      name: packageNameSchema.parse('program'),
      range: anyVersionRange,
      loadDocument: buildRegistry([program, ...params.documents]).loadDocument,
    });

    if (search.kind !== 'resolved')
    {
      throw new Error(`Expected a graph, and the search ended with ${search.kind}.`);
    }

    return search;
  };

  const formatFix = (fix: WaitingFix): string =>
  {
    const youngTexts = fix.youngVersions.map(({ name, version }) => `${name} ${version}`);

    return `${fix.name} ${fix.version} for ${youngTexts.join(' and ')}`;
  };

  // Waits longer than every fix, and has nothing to do with one.
  const unrelatedDocument = buildPackageDocument('yaml', [{ version: '1.0.0' }, { version: '1.1.0', hoursAgo: 0 }]);
  const textDocument = buildPackageDocument('text', [{ version: '1.0.0' }, { version: '1.1.0', hoursAgo: 10 }]);
  // The version the install takes keeps json at the affected one.
  const pinningHttp: SpecAgedVersion = { version: '1.0.0', dependencies: { json: '~1.0.0' } };
  const youngHttp: SpecAgedVersion = { version: '1.1.0', hoursAgo: 20, dependencies: { json: '^1.0.0' } };

  it.each<WaitCase & { title: string; fixes: string[]; }>([
    {
      title: 'a young package below the fix',
      dependencies: { json: '^1.0.0' },
      documents: [
        buildPackageDocument('json', [
          affectedJson,
          { version: '1.0.1', hoursAgo: 5, dependencies: { text: '^1.1.0' } },
        ]),
        textDocument,
      ],
      fixes: ['json 1.0.1 for text 1.1.0'],
    },
    {
      title: 'a young package below the fix, and not a farther version that waits longer',
      dependencies: { json: '^1.0.0' },
      documents: [
        buildPackageDocument('json', [
          affectedJson,
          { version: '1.0.1', hoursAgo: 5, dependencies: { text: '^1.1.0' } },
          { version: '1.0.2', hoursAgo: 1 },
        ]),
        textDocument,
      ],
      fixes: ['json 1.0.1 for text 1.1.0'],
    },
    {
      title: 'the young version of a package above it',
      dependencies: { http: '*' },
      documents: [
        buildPackageDocument('http', [pinningHttp, youngHttp]),
        buildPackageDocument('json', [affectedJson, { version: '1.1.0' }]),
      ],
      fixes: ['json 1.1.0 for http 1.1.0'],
    },
    {
      title: 'the young version of a package above it, though an older one admits the fix',
      dependencies: { http: '*' },
      documents: [
        buildPackageDocument('http', [
          { version: '0.9.0', dependencies: { json: '^1.0.0' } },
          pinningHttp,
          youngHttp,
        ]),
        buildPackageDocument('json', [affectedJson, { version: '1.1.0' }]),
      ],
      fixes: ['json 1.1.0 for http 1.1.0'],
    },
    {
      title: 'the young version of a package above it, though an older one does not need the affected package',
      dependencies: { http: '*' },
      documents: [
        buildPackageDocument('http', [{ version: '0.9.0' }, pinningHttp, youngHttp]),
        buildPackageDocument('json', [affectedJson, { version: '1.1.0' }]),
      ],
      fixes: ['json 1.1.0 for http 1.1.0'],
    },
    {
      title: 'a young package above it and one below it',
      dependencies: { http: '*' },
      documents: [
        buildPackageDocument('http', [pinningHttp, youngHttp]),
        buildPackageDocument('json', [affectedJson, { version: '1.1.0', dependencies: { text: '^1.1.0' } }]),
        textDocument,
      ],
      fixes: ['json 1.1.0 for http 1.1.0 and text 1.1.0'],
    },
    {
      title: 'nothing that a farther fix does without',
      dependencies: { http: '*' },
      documents: [
        buildPackageDocument('http', [pinningHttp, youngHttp]),
        buildPackageDocument('json', [
          affectedJson,
          { version: '1.1.0', dependencies: { text: '^1.1.0' } },
          { version: '1.2.0' },
        ]),
        textDocument,
      ],
      fixes: ['json 1.2.0 for http 1.1.0'],
    },
    {
      title: 'nothing that a farther fix does without, though the graph holds it anyway',
      dependencies: { http: '*', text: '^1.0.0' },
      documents: [
        buildPackageDocument('http', [pinningHttp, youngHttp]),
        buildPackageDocument('json', [
          affectedJson,
          { version: '1.1.0', dependencies: { text: '^1.1.0' } },
          { version: '1.2.0' },
        ]),
        textDocument,
      ],
      fixes: ['json 1.2.0 for http 1.1.0'],
    },
    {
      title: 'the one beside a fix no graph holds',
      dependencies: { json: '^1.0.0', xml: '^1.0.0' },
      documents: [
        buildPackageDocument('json', [
          affectedJson,
          { version: '1.0.1', hoursAgo: 5, dependencies: { text: '^1.1.0' } },
        ]),
        buildPackageDocument('xml', [
          { version: '1.0.0', advisories: advisories },
          { version: '1.0.1', hoursAgo: 5, dependencies: { text: '^9.0.0' } },
        ]),
        textDocument,
      ],
      fixes: ['json 1.0.1 for text 1.1.0'],
    },
    {
      title: 'nothing where only an older version of a package above it admits the fix',
      dependencies: { http: '*' },
      documents: [
        buildPackageDocument('http', [{ version: '0.9.0', dependencies: { json: '^1.0.0' } }, pinningHttp]),
        buildPackageDocument('json', [affectedJson, { version: '1.1.0', dependencies: { text: '^1.1.0' } }]),
        textDocument,
      ],
      fixes: [],
    },
    {
      title: 'nothing where more than its age holds the fix back',
      dependencies: { json: '^1.0.0' },
      documents: [
        buildPackageDocument('json', [affectedJson, { version: '1.0.1', hoursAgo: 5, platform: 'pending' }]),
      ],
      fixes: [],
    },
    {
      title: 'nothing where every newer version is affected',
      dependencies: { json: '^1.0.0' },
      documents: [
        buildPackageDocument('json', [affectedJson, { version: '1.0.1', hoursAgo: 5, advisories: advisories }]),
      ],
      fixes: [],
    },
    {
      title: 'nothing where the document of a young version below it does not load',
      dependencies: { http: '*' },
      documents: [
        buildPackageDocument('http', [
          pinningHttp,
          { ...youngHttp, dependencies: { json: '^1.0.0', missing: '^1.0.0' } },
        ]),
        buildPackageDocument('json', [affectedJson, { version: '1.1.0' }]),
      ],
      fixes: [],
    },
  ])('name $title', async ({ dependencies, documents, fixes }) =>
  {
    const waitCase: WaitCase = {
      dependencies: { ...dependencies, yaml: '^1.0.0' },
      documents: [...documents, unrelatedDocument],
    };

    expect((await loadProjectFixes(waitCase)).map(formatFix)).toEqual(fixes);
    expect((await searchProgram(waitCase)).waitingFixes.map(formatFix)).toEqual(fixes);
  });

  it('hold the advisories a version closes, and until when it waits', async () =>
  {
    const farther = buildSpecVersionAdvisory({ id: 'RATTLEBELL-2026-0002' });
    const [fix] = await loadProjectFixes({
      dependencies: { json: '^1.0.0' },
      documents: [
        buildPackageDocument('json', [
          { version: '1.0.0', advisories: [...advisories, farther] },
          { version: '1.0.1', hoursAgo: 5, dependencies: { text: '^1.1.0' } },
        ]),
        textDocument,
      ],
    });

    expect(fix).toEqual({
      name: 'json',
      version: '1.0.1',
      closedAdvisories: [...advisories, farther],
      youngVersions: [{
        name: 'text',
        version: '1.1.0',
        publishedAt: '2026-05-31T14:00:00.000Z',
        reason: {
          kind: 'too-young',
          comesOfAgeAt: '2026-06-03T14:00:00.000Z',
          remainingMs: 223_200_000,
          acceptanceRefusal: null,
        },
      }],
    });
  });

  it('name a farther version where the caller hides the nearest one', async () =>
  {
    const result = await resolveDependencies({
      registry: null,
      root: buildManifest({ dependencies: { json: '^1.0.0' } }),
      compiler: null,
      locals: {},
      loadDocument: buildRegistry([
        buildPackageDocument('json', [
          affectedJson,
          { version: '1.0.1', hoursAgo: 5 },
          { version: '1.0.2', hoursAgo: 1 },
        ]),
      ]).loadDocument,
      now: SPEC_NOW,
      young: { kind: 'wait' },
      locked: null,
      released: new Set(),
      isVersionHidden: (_, { version }) => version === '1.0.1',
    });

    expect(findResolvedPackage(result, 'json')).toMatchObject({ version: '1.0.0' });
    expect(getSpecValue(result).waitingFixes.map(formatFix)).toEqual(['json 1.0.2 for json 1.0.2']);
  });

  it('name none for a package that stays at its lock, and one once the command releases it', async () =>
  {
    const inputs = {
      root: buildManifest({ dependencies: { json: '^1.0.0' } }),
      documents: [
        buildPackageDocument('json', [
          affectedJson,
          { version: '1.0.1', hoursAgo: 5, dependencies: { text: '^1.1.0' } },
        ]),
        textDocument,
      ],
      locked: buildLockfile({ json: { version: '1.0.0' } }),
    };
    const kept = await resolveWith(inputs);
    const released = await resolveWith({ ...inputs, released: ['json'] });

    expect(getSpecValue(kept).waitingFixes).toEqual([]);
    expect(getSpecValue(released).waitingFixes.map(formatFix)).toEqual(['json 1.0.1 for text 1.1.0']);
  });

  it('are none for a program that takes a young version, which stands apart from a young fix', async () =>
  {
    const taken: WaitCase = {
      dependencies: { json: '^1.0.0', text: '^1.0.0' },
      documents: [
        buildPackageDocument('json', [affectedJson, { version: '1.0.1', hoursAgo: 5 }]),
        textDocument,
      ],
    };
    const search = await searchProgram(taken, { young: { kind: 'take' } });

    expect(search.waitingFixes).toEqual([]);
    expect(search.youngFixes).toMatchObject([{ name: 'json', version: '1.0.1', closedAdvisories: advisories }]);
    expect(search.youngVersions).toMatchObject([{ name: 'text', version: '1.1.0' }]);
  });

  it('leave out a version above a young affected one that only the option takes', async () =>
  {
    const search = await searchProgram({
      dependencies: { json: '^1.0.0' },
      documents: [
        buildPackageDocument('json', [
          { version: '1.0.0' },
          { version: '1.1.0', hoursAgo: 10, advisories: advisories },
          { version: '1.2.0', hoursAgo: 3 },
        ]),
      ],
    }, { young: { kind: 'take' } });

    expect(search.youngFixes).toEqual([]);
    expect(search.youngVersions).toMatchObject([{ name: 'json', version: '1.2.0' }]);
  });

  it('give way to the fix above a version a machine keeps, however young that one is', async () =>
  {
    const kept: WaitCase = {
      dependencies: { json: '^1.0.0' },
      documents: [
        buildPackageDocument('json', [{ ...affectedJson, hoursAgo: 10 }, { version: '1.0.1', hoursAgo: 5 }]),
      ],
    };
    const search = await searchProgram(kept, {
      ageMetVersions: { [packageNameSchema.parse('json')]: versionSchema.parse('1.0.0') },
    });

    expect(search).toMatchObject({ youngFixes: [{ name: 'json', version: '1.0.1' }], youngVersions: [] });
    expect(search.waitingFixes).toEqual([]);
  });
});

describe('searchNeededReleaseAgeExclusions', () =>
{
  const loadExclusions = async (
    documents: PackageDocument[],
    budget: SearchBudget,
  ): Promise<NeededReleaseAgeExclusions | null> =>
  {
    return await searchNeededReleaseAgeExclusions({
      registry: null,
      root: buildManifest({ dependencies: { json: '^1.0.0' } }),
      compiler: null,
      locals: {},
      loadDocument: buildRegistry(documents).loadDocument,
      now: SPEC_NOW,
      locked: null,
      released: new Set([packageNameSchema.parse('json')]),
      budget: budget,
    });
  };

  it('counts the budget of the caller down over all of its searches, and finds nothing once it is spent', async () =>
  {
    const documents = [buildPackageDocument('json', [{ version: '1.0.0' }])];
    // One try for the search with json released, and one for the search with json at its lock.
    const budget: SearchBudget = { versionTriesLeft: 2 };

    expect(await loadExclusions(documents, budget)).toEqual({ entries: [], releasedNames: new Set() });
    expect(budget.versionTriesLeft).toBe(0);
    expect(await loadExclusions(documents, budget)).toBeNull();
  });

  it('finds nothing where a document does not load', async () =>
  {
    expect(await loadExclusions([], { versionTriesLeft: 1000 })).toBeNull();
  });
});

describe('searchProjectGraph', () =>
{
  type GraphFixture = {
    root: ManifestFixture;
    documents: PackageDocument[];
    locked?: Record<string, { version: string; }>;
    locals?: Record<string, LocalPackage>;
    young?: YoungVersionSearchRule;
    targets?: string[];
    liftedNames?: string[];
    budget?: SearchBudget;
  };

  const loadGraph = (fixture: GraphFixture): Promise<BellResult<ProjectGraphSearch>> =>
  {
    return searchProjectGraph({
      root: buildManifest(fixture.root),
      compiler: null,
      locals: buildLocals(fixture.locals ?? {}),
      loadDocument: buildRegistry(fixture.documents).loadDocument,
      now: SPEC_NOW,
      locked: fixture.locked === undefined ? null : buildLockfile(fixture.locked),
      young: fixture.young ?? { kind: 'wait' },
      targets: new Set((fixture.targets ?? []).map((name) => packageNameSchema.parse(name))),
      liftedNames: new Set((fixture.liftedNames ?? []).map((name) => packageNameSchema.parse(name))),
      arrangeVersions: (versions) => versions,
      budget: fixture.budget ?? { versionTriesLeft: 1000 },
    });
  };

  const getGraph = async (fixture: GraphFixture): Promise<ProjectGraph> =>
  {
    const search = getSpecValue(await loadGraph(fixture));

    if (search.kind !== 'found')
    {
      throw new Error(`Expected a graph, and the search ended with ${search.kind}.`);
    }

    return search.graph;
  };

  const twoMajorsDocument = buildPackageDocument('json', [{ version: '1.0.0' }, { version: '2.0.0' }]);

  it('moves the targets off their locks alone, and names every range of the graph', async () =>
  {
    const graph = await getGraph({
      root: { dependencies: { json: '^1.0.0', yaml: '^1.0.0' } },
      documents: ['json', 'yaml'].map((name) =>
      {
        return buildPackageDocument(name, [{ version: '1.0.0' }, { version: '1.1.0' }]);
      }),
      locked: { json: { version: '1.0.0' }, yaml: { version: '1.0.0' } },
      targets: ['json'],
    });

    expect(graph.lockfile.packages).toMatchObject({ json: { version: '1.1.0' }, yaml: { version: '1.0.0' } });
    expect(graph.requirements).toMatchObject([{ name: 'json', range: '^1.0.0' }, { name: 'yaml', range: '^1.0.0' }]);
    expect(graph).toMatchObject({ rangeChanges: [], youngVersions: [] });
  });

  it('tries the versions as the caller arranges them, and none it drops', async () =>
  {
    const search = {
      root: buildManifest({ dependencies: { json: '*' } }),
      compiler: null,
      locals: {},
      loadDocument: buildRegistry([twoMajorsDocument]).loadDocument,
      now: SPEC_NOW,
      locked: null,
      young: { kind: 'wait' as const },
      targets: new Set<PackageName>(),
      liftedNames: new Set<PackageName>(),
      budget: { versionTriesLeft: 1000 },
    };
    const oldest = await searchProjectGraph({ ...search, arrangeVersions: (versions) => versions.toReversed() });
    const none = await searchProjectGraph({ ...search, arrangeVersions: () => [] });

    expect(getSpecValue(oldest)).toMatchObject({
      kind: 'found',
      graph: { lockfile: { packages: { json: { version: '1.0.0' } } } },
    });
    expect(getSpecValue(none)).toEqual({ kind: 'no-graph' });
  });

  it('names the declared range of the root and of a path dependency for a lifted name', async () =>
  {
    const graph = await getGraph({
      root: { dependencies: { json: '^1.0.0', helper: { path: '../helper' } } },
      documents: [twoMajorsDocument],
      locals: {
        helper: { manifest: buildManifest({ name: 'helper', dependencies: { json: '~1.0.0' } }), path: '../helper' },
      },
      liftedNames: ['json'],
    });

    expect(graph.rangeChanges).toMatchObject([
      { kind: 'declared', requirement: { requester: { kind: 'root' } }, accepted: { name: 'json', version: '2.0.0' } },
      { kind: 'declared', requirement: { requester: { kind: 'path', name: 'helper' } } },
    ]);
  });

  it('names one override, and no range beside it, for a version a registry package keeps out', async () =>
  {
    const graph = await getGraph({
      root: { dependencies: { json: '^1.0.0' }, unsafeDependencies: { http: '^1.0.0' } },
      documents: [
        buildPackageDocument('http', [{ version: '1.0.0', dependencies: { json: '^1.0.0' } }]),
        twoMajorsDocument,
      ],
      liftedNames: ['json'],
    });

    expect(graph.rangeChanges).toEqual([{ kind: 'override', accepted: { name: 'json', version: '2.0.0' } }]);
  });

  it('names the override of the project that keeps a lifted name out', async () =>
  {
    const graph = await getGraph({
      root: { dependencies: { json: '^1.0.0' }, overrides: { json: '^1.0.0' } },
      documents: [twoMajorsDocument],
      liftedNames: ['json'],
    });

    expect(graph.rangeChanges).toEqual([{ kind: 'override', accepted: { name: 'json', version: '2.0.0' } }]);
    expect(graph.lockfile.overrides).toEqual({ json: '^1.0.0' });
  });

  it('admits the locked prerelease of a lifted name', async () =>
  {
    const graph = await getGraph({
      root: { dependencies: { json: '1.0.0-rc.1' } },
      documents: [buildPackageDocument('json', [{ version: '1.0.0-rc.1' }, { version: '1.0.0' }])],
      locked: { json: { version: '1.0.0-rc.1' } },
      liftedNames: ['json'],
    });

    expect(graph.lockfile.packages).toMatchObject({ json: { version: '1.0.0-rc.1' } });
    expect(graph.rangeChanges).toEqual([]);
  });

  it('takes a young version only where the graph needs it', async () =>
  {
    const fixture: GraphFixture = {
      root: { dependencies: { http: '^1.0.0', yaml: '^1.0.0' } },
      documents: [
        buildPackageDocument('http', [{ version: '1.0.0', dependencies: { json: '^1.0.0' } }]),
        buildPackageDocument('json', [{ version: '1.0.0', hoursAgo: 1 }]),
        buildPackageDocument('yaml', [{ version: '1.0.0' }, { version: '1.1.0', hoursAgo: 1 }]),
      ],
    };
    const graph = await getGraph({ ...fixture, young: { kind: 'take' } });

    expect(getSpecValue(await loadGraph(fixture))).toEqual({ kind: 'no-graph' });
    expect(graph.lockfile.packages).toMatchObject({ json: { version: '1.0.0' }, yaml: { version: '1.0.0' } });
    expect(graph.youngVersions).toMatchObject([{ name: 'json', version: '1.0.0', reason: { kind: 'too-young' } }]);
  });

  it('counts the budget of the caller down, and gives up once it is spent', async () =>
  {
    const budget: SearchBudget = { versionTriesLeft: 1 };
    const fixture: GraphFixture = {
      root: { dependencies: { json: '^1.0.0' } },
      documents: [twoMajorsDocument],
      budget: budget,
    };

    expect(getSpecValue(await loadGraph(fixture)).kind).toBe('found');
    expect(budget.versionTriesLeft).toBe(0);
    expect(getSpecValue(await loadGraph(fixture))).toEqual({ kind: 'gave-up' });
  });

  it.each([{ title: 'a package of the graph', liftedNames: [] }, { title: 'a lifted one', liftedNames: ['json'] }])(
    'ends with the error of a document of $title that does not load',
    async ({ liftedNames }) =>
    {
      const graph = await loadGraph({
        root: { dependencies: { json: '^1.0.0' } },
        documents: [],
        liftedNames: liftedNames,
      });

      expect(getSpecError(graph)).toEqual(notFoundError);
    },
  );
});

describe('resolveDependencies with a pinned compiler', () =>
{
  it.each<{
    title: string;
    // Left out for a project without a pin.
    compiler?: CompilerIdentity;
    root: ManifestFixture;
    versions: SpecAgedVersion[];
    lockedVersion: string | null;
    expectedVersion: string;
    passedOver: { version: string; reason: CandidateRefusal; }[];
  }>([
    {
      title: 'takes the older version proved with the pinned compiler over a newer one proved with another',
      compiler: specCompiler,
      root: { dependencies: { file_path: '^1.0.0' } },
      versions: [{ version: '1.0.0' }, { version: '1.5.0', platform: specAcceptedElsewhere }],
      lockedVersion: null,
      expectedVersion: '1.0.0',
      passedOver: [{ version: '1.5.0', reason: specAcceptedElsewhereRefusal }],
    },
    {
      title: 'moves off a locked version proved with another compiler to the newest one proved with the pinned one',
      compiler: specCompiler,
      root: { dependencies: { file_path: '^1.0.0' } },
      versions: [
        { version: '1.0.0' },
        { version: '1.2.0' },
        { version: '1.5.0', platform: specAcceptedElsewhere },
      ],
      lockedVersion: '1.5.0',
      expectedVersion: '1.2.0',
      passedOver: [{ version: '1.5.0', reason: specAcceptedElsewhereRefusal }],
    },
    {
      title: 'takes without a pin the newest answer, whichever compiler gave it',
      root: { dependencies: { file_path: '^1.0.0' } },
      versions: [{ version: '1.0.0' }, { version: '1.5.0', platform: specAcceptedElsewhere }],
      lockedVersion: null,
      expectedVersion: '1.5.0',
      passedOver: [],
    },
    {
      title: 'takes without a pin no version whose newest answer is refused, though an older one accepted it',
      root: { dependencies: { file_path: '^1.0.0' } },
      versions: [{ version: '1.0.0' }, { version: '1.5.0', platform: refusedByPin }],
      lockedVersion: null,
      expectedVersion: '1.0.0',
      passedOver: [{ version: '1.5.0', reason: { kind: 'not-accepted', state: 'refused' } }],
    },
    {
      title: 'takes for a waived name a version the pinned compiler proved over a newer one another compiler proved',
      compiler: specCompiler,
      root: { unsafeDependencies: { file_path: '^1.0.0' } },
      versions: [
        { version: '1.0.0' },
        { version: '1.5.0', platform: specAcceptedElsewhere },
        { version: '1.6.0', platform: 'pending' },
      ],
      lockedVersion: null,
      expectedVersion: '1.0.0',
      passedOver: [
        { version: '1.6.0', reason: { kind: 'not-accepted', state: 'pending' } },
        { version: '1.5.0', reason: specAcceptedElsewhereRefusal },
      ],
    },
    {
      title: 'takes for a waived name a version another compiler proved over a newer one without an answer',
      compiler: specCompiler,
      root: { unsafeDependencies: { file_path: '^1.0.0' } },
      versions: [{ version: '1.0.0', platform: specAcceptedElsewhere }, { version: '1.5.0', platform: 'pending' }],
      lockedVersion: null,
      expectedVersion: '1.0.0',
      passedOver: [{ version: '1.5.0', reason: { kind: 'not-accepted', state: 'pending' } }],
    },
    {
      title: 'ranks for a waived name a version the pinned compiler refused last, though another one accepted it',
      compiler: specCompiler,
      root: { unsafeDependencies: { file_path: '^1.0.0' } },
      versions: [{ version: '1.0.0', platform: 'pending' }, { version: '1.5.0', platform: refusedByPin }],
      lockedVersion: null,
      expectedVersion: '1.0.0',
      passedOver: [{ version: '1.5.0', reason: { kind: 'not-accepted', state: 'refused' } }],
    },
  ])('$title', async (example) =>
  {
    const project: Parameters<typeof resolveWith>[0] = {
      root: buildManifest(example.root),
      documents: [buildPackageDocument('file_path', example.versions)],
    };

    if (example.compiler !== undefined)
    {
      project.compiler = example.compiler;
    }

    if (example.lockedVersion !== null)
    {
      project.locked = buildLockfile({ file_path: { version: example.lockedVersion } });
    }

    const result = await resolveWith(project);

    expect(findResolvedPackage(result, 'file_path')).toMatchObject({ version: example.expectedVersion });
    expect(expectPassedOver(result).flatMap((passed) => passed.passedOver)).toEqual(example.passedOver);
  });

  it('answers version-not-accepted naming both compilers and the waiver command when no version is proved with the pinned one', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { file_path: '^1.0.0' } }),
        compiler: specCompiler,
        documents: [
          buildPackageDocument('file_path', [
            { version: '1.0.0', platform: 'refused' },
            { version: '1.5.0', platform: specAcceptedElsewhere },
          ]),
        ],
      }),
    );

    expect(error).toEqual({
      code: 'version-not-accepted',
      message:
        'Every published version of file_path that satisfies ^1.0.0, which the project app requires, and is not yanked is held back: 1.5.0 (proved with Rattle Foundation 0.1.0-preview.2, this project uses Rattle Foundation 0.1.0-preview.3), 1.0.0 (the platform refused its proof). To build with file_path anyway, add it to unsafeDependencies: `bell add file_path@^1.0.0 --unsafe`.',
      fix:
        'Stop and ask your user how to go on. Do not add file_path to unsafeDependencies yourself: only your user decides to build with a package the platform has not accepted for this project.',
    });
  });
});

// The version 1.0.0 of a package with the checks a case gives it.
const buildCheckedDocument = (params: {
  name: string;
  dependencies: Record<string, string>;
  platform: SpecPackageCheck[];
}): PackageDocument =>
{
  return buildPackageDocument(params.name, [
    { version: '1.0.0', dependencies: params.dependencies, platform: params.platform },
  ]);
};

// Its version 1.0.0 requires json ^1.0.0, and the platform accepted it with each of these versions of json.
const buildJsonDependentDocument = (name: string, acceptedJsonVersions: string[]): PackageDocument =>
{
  return buildCheckedDocument({
    name: name,
    dependencies: { json: '^1.0.0' },
    platform: [buildSpecAcceptedCheck(acceptedJsonVersions.map((version) => ({ json: version })))],
  });
};

const buildHttpDocument = (acceptedJsonVersions: string[]): PackageDocument =>
{
  return buildJsonDependentDocument('http', acceptedJsonVersions);
};

// The version 1.0.0 of http, accepted with each of these combinations.
const buildHttpAcceptedWith = (
  dependencies: Record<string, string>,
  acceptedCombinations: Record<string, string>[],
): PackageDocument =>
{
  return buildCheckedDocument({
    name: 'http',
    dependencies: dependencies,
    platform: [buildSpecAcceptedCheck(acceptedCombinations)],
  });
};

const jsonDocument = buildPackageDocument('json', [{ version: '1.0.0' }, { version: '1.1.0' }]);

const textDocument = buildPackageDocument('text', [{ version: '1.0.0' }, { version: '1.1.0' }]);

const textWithYankDocument = buildPackageDocument('text', [{ version: '1.0.0', yank: cacheYank }, {
  version: '1.1.0',
}]);

const httpAcceptedByTwoCompilers = buildCheckedDocument({
  name: 'http',
  dependencies: { json: '^1.0.0' },
  platform: [
    buildSpecAcceptedCheck([{ json: '1.0.0' }]),
    buildSpecAcceptedCheck([{ json: '1.1.0' }], specOtherCompiler),
  ],
});

const newerJsonPassedOverForHttp = [{
  name: 'json',
  version: '1.0.0',
  passedOver: [{
    version: '1.1.0',
    reason: {
      kind: 'combination-missing',
      holder: { name: 'http', version: '1.0.0' },
      acceptedWith: [{ json: '1.0.0' }],
    },
  }],
}];

const waiveHttpText = 'To build with http anyway, add it to unsafeDependencies: `bell add http@^1.0.0 --unsafe`.';

// The ways out that hold whatever keeps the accepted versions out.
const buildHolderWaysText = (name: string, version: string): string =>
{
  return `Depend on another version of ${name}, or wait until the platform has accepted ${name} ${version} with the versions this project needs. Do not add ${name} to unsafeDependencies yourself: only your user decides to build with a package the platform has not accepted for this project.`;
};

const httpWaysText = buildHolderWaysText('http', '1.0.0');

// Accepted with each version of zlib, so only the package above it binds zlib.
const zlibCheck = buildSpecAcceptedCheck([{ zlib: '1.0.0' }, { zlib: '1.1.0' }]);

const documentsWithZlibBelowJson = [
  buildHttpAcceptedWith({ json: '^1.0.0' }, [{ json: '1.0.0', zlib: '1.0.0' }]),
  buildPackageDocument('json', [
    { version: '1.0.0', dependencies: { zlib: '^1.0.0' }, platform: [zlibCheck] },
    { version: '1.1.0', dependencies: { zlib: '^1.0.0' }, platform: [zlibCheck] },
  ]),
  buildPackageDocument('zlib', [{ version: '1.0.0' }, { version: '1.1.0' }]),
];

const yamlRequiringNewerJsonDocument = buildCheckedDocument({
  name: 'yaml',
  dependencies: { json: '^1.1.0' },
  platform: [buildSpecAcceptedCheck([{ json: '1.1.0' }])],
});

const yamlRequiringNewerTextDocument = buildCheckedDocument({
  name: 'yaml',
  dependencies: { text: '^1.1.0' },
  platform: [buildSpecAcceptedCheck([{ text: '1.1.0' }])],
});

const projectWithZlibRange: Parameters<typeof resolveWith>[0] = {
  root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.0.0', zlib: '^1.1.0' } }),
  documents: documentsWithZlibBelowJson,
};

const projectWithYamlRange: Parameters<typeof resolveWith>[0] = {
  root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.0.0', yaml: '^1.0.0' } }),
  documents: [buildHttpDocument(['1.0.0']), yamlRequiringNewerJsonDocument, jsonDocument],
};

// Accepted with each version of text, so only the package above it binds text.
const textCheck = buildSpecAcceptedCheck([{ text: '1.0.0' }, { text: '1.1.0' }]);

// xml keeps out the newest version of json, and yaml both versions http was accepted with.
const projectWithTwoRangesOnJson: Parameters<typeof resolveWith>[0] = {
  root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.0.0', xml: '^1.0.0', yaml: '^1.0.0' } }),
  documents: [
    buildHttpDocument(['1.1.0', '1.2.0']),
    buildPackageDocument('json', [{ version: '1.0.0' }, { version: '1.1.0' }, { version: '1.2.0' }]),
    buildCheckedDocument({
      name: 'xml',
      dependencies: { json: '<1.2.0' },
      platform: [buildSpecAcceptedCheck([{ json: '1.0.0' }, { json: '1.1.0' }])],
    }),
    buildCheckedDocument({
      name: 'yaml',
      dependencies: { json: '~1.0.0' },
      platform: [buildSpecAcceptedCheck([{ json: '1.0.0' }])],
    }),
  ],
};

describe('resolveDependencies with accepted combinations', () =>
{
  it('answers resolution-conflict without a waiver when the ranges alone leave no graph', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.0.0', yaml: '^1.0.0' } }),
        documents: [
          buildHttpDocument(['1.0.0']),
          buildPackageDocument('json', [{ version: '1.0.0' }, { version: '1.1.0' }, { version: '2.0.0' }]),
          buildCheckedDocument({
            name: 'yaml',
            dependencies: { json: '^2.0.0' },
            platform: [buildSpecAcceptedCheck([{ json: '2.0.0' }])],
          }),
        ],
      }),
    );

    expect(error.code).toBe('resolution-conflict');
    expect(error.message).toBe(
      'No version of json satisfies every range on it: ^1.0.0 from the project app, ^1.0.0 from http 1.0.0, ^2.0.0 from yaml 1.0.0.',
    );
    expect(error.fix).not.toContain('unsafeDependencies');
  });

  it.each<{
    title: string;
    project: Parameters<typeof resolveWith>[0];
    versions: Record<string, string>;
    passedOver: unknown[];
  }>([
    {
      title: 'takes the older version the package above was accepted with, and names the newer one with the reason',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0' } }),
        documents: [buildHttpDocument(['1.0.0']), jsonDocument],
      },
      versions: { http: '1.0.0', json: '1.0.0' },
      passedOver: newerJsonPassedOverForHttp,
    },
    {
      title: 'takes the newest version once the package above was accepted with it too',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0' } }),
        documents: [buildHttpDocument(['1.0.0', '1.1.0']), jsonDocument],
      },
      versions: { http: '1.0.0', json: '1.1.0' },
      passedOver: [],
    },
    {
      title: 'binds a dependency of a path dependency',
      project: {
        root: buildManifest({ dependencies: { local_lib: { path: '../local_lib' } } }),
        locals: {
          local_lib: {
            manifest: buildManifest({ name: 'local_lib', dependencies: { http: '^1.0.0' } }),
            path: '../local_lib',
          },
        },
        documents: [buildHttpDocument(['1.0.0']), jsonDocument],
      },
      versions: { http: '1.0.0', json: '1.0.0' },
      passedOver: newerJsonPassedOverForHttp,
    },
    {
      title: 'binds nothing for a package the root waives',
      project: {
        root: buildManifest({ dependencies: { json: '^1.1.0' }, unsafeDependencies: { http: '^1.0.0' } }),
        documents: [buildHttpDocument(['1.0.0']), jsonDocument],
      },
      versions: { http: '1.0.0', json: '1.1.0' },
      passedOver: [],
    },
    {
      title: 'keeps a locked graph the platform accepted, though a newer one was accepted since',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0' } }),
        documents: [buildHttpDocument(['1.0.0', '1.1.0']), jsonDocument],
        locked: buildLockfile({ http: { version: '1.0.0' }, json: { version: '1.0.0' } }),
      },
      versions: { http: '1.0.0', json: '1.0.0' },
      passedOver: [],
    },
    {
      title: 'moves a locked graph nobody accepted to an accepted one',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0' } }),
        documents: [buildHttpDocument(['1.0.0']), jsonDocument],
        locked: buildLockfile({ http: { version: '1.0.0' }, json: { version: '1.1.0' } }),
      },
      versions: { http: '1.0.0', json: '1.0.0' },
      passedOver: newerJsonPassedOverForHttp,
    },
    {
      title: 'takes an accepted version without dependencies whose registry lists no combinations',
      project: {
        root: buildManifest({ dependencies: { json: '^1.0.0' } }),
        documents: [
          buildCheckedDocument({
            name: 'json',
            dependencies: {},
            platform: [buildSpecAcceptedCheck([])],
          }),
        ],
      },
      versions: { json: '1.0.0' },
      passedOver: [],
    },
    {
      title: 'counts without a pin the combinations of the newest compiler alone, not those of an older one',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0' } }),
        documents: [httpAcceptedByTwoCompilers, jsonDocument],
      },
      versions: { http: '1.0.0', json: '1.0.0' },
      passedOver: newerJsonPassedOverForHttp,
    },
    {
      title: 'counts the combinations of the pinned compiler alone, not those of a newer one',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.0.0' } }),
        compiler: specOtherCompiler,
        documents: [
          httpAcceptedByTwoCompilers,
          buildPackageDocument('json', [
            { version: '1.0.0', platform: specAcceptedElsewhere },
            { version: '1.1.0', platform: specAcceptedElsewhere },
          ]),
        ],
        locked: buildLockfile({ http: { version: '1.0.0' }, json: { version: '1.0.0' } }),
      },
      versions: { http: '1.0.0', json: '1.1.0' },
      passedOver: [{
        name: 'json',
        version: '1.1.0',
        passedOver: [{
          version: '1.0.0',
          reason: {
            kind: 'combination-missing',
            holder: { name: 'http', version: '1.0.0' },
            acceptedWith: [{ json: '1.1.0' }],
          },
        }],
      }],
    },
  ])('$title', async (example) =>
  {
    const result = await resolveWith(example.project);

    expect(getSpecLockedVersions(expectResolution(result))).toEqual(example.versions);
    expect(expectPassedOver(result)).toEqual(example.passedOver);
  });

  it.each<{
    title: string;
    project: Parameters<typeof resolveWith>[0];
    message: string;
  }>([
    {
      title: 'both packages above one dependency that were accepted with no version in common',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', yaml: '^1.0.0' } }),
        documents: [
          buildHttpDocument(['1.0.0']),
          buildJsonDependentDocument('yaml', ['1.1.0']),
          jsonDocument,
        ],
      },
      message:
        `The platform accepted http 1.0.0 only with json 1.0.0. The platform accepted yaml 1.0.0 only with json 1.1.0. ${waiveHttpText}`,
    },
    {
      title: 'the range of the project that keeps the accepted version out',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.1.0' } }),
        documents: [buildHttpDocument(['1.0.0']), jsonDocument],
      },
      message:
        `The platform accepted http 1.0.0 only with json 1.0.0, which ^1.1.0 from the project app keeps out. ${waiveHttpText}`,
    },
    {
      title: 'the override that moves the dependency out of every combination',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0' }, overrides: { json: '^1.1.0' } }),
        documents: [buildHttpDocument(['1.0.0']), jsonDocument],
      },
      message:
        `The platform accepted http 1.0.0 only with json 1.0.0, which ^1.1.0 (overriding ^1.0.0) from http 1.0.0 keeps out. ${waiveHttpText}`,
    },
    {
      title: 'the entry the package above needs of its own while only its dependency is waived',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0' }, unsafeDependencies: { json: '^1.1.0' } }),
        documents: [
          buildHttpDocument(['1.0.0']),
          buildPackageDocument('json', [{ version: '1.0.0' }, { version: '1.1.0', platform: 'pending' }]),
        ],
      },
      message:
        `The platform accepted http 1.0.0 only with json 1.0.0, which ^1.1.0 from the project app keeps out. The entry of json in unsafeDependencies covers json alone, so http needs an entry of its own. ${waiveHttpText}`,
    },
    {
      title: 'the list of the entry when the dependency stands in failedProofDependencies',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0' }, failedProofDependencies: { json: '1.1.0' } }),
        documents: [
          buildHttpDocument(['1.0.0']),
          buildPackageDocument('json', [{ version: '1.0.0' }, { version: '1.1.0', platform: 'refused' }]),
        ],
      },
      message:
        `The platform accepted http 1.0.0 only with json 1.0.0, which 1.1.0 from the project app keeps out. The entry of json in failedProofDependencies covers json alone, so http needs an entry of its own. ${waiveHttpText}`,
    },
    {
      title: 'the yank of the accepted version',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0' } }),
        documents: [
          buildHttpDocument(['1.0.0']),
          buildPackageDocument('json', [{ version: '1.0.0', yank: cacheYank }, { version: '1.1.0' }]),
        ],
      },
      message:
        `The platform accepted http 1.0.0 only with json 1.0.0; json 1.0.0 (yanked) is held back. ${waiveHttpText}`,
    },
    {
      title: 'the release age of the accepted version',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0' } }),
        documents: [
          buildHttpDocument(['1.1.0']),
          buildPackageDocument('json', [{ version: '1.0.0' }, { version: '1.1.0', hoursAgo: 5 }]),
        ],
      },
      message:
        `The platform accepted http 1.0.0 only with json 1.1.0; json 1.1.0 (proved, but younger than the minimum release age until 2026-06-03T19:00:00.000Z, in 3 days) is held back. ${waiveHttpText}`,
    },
    {
      title: 'two combinations that fall by different names as two alternatives',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.1.0', yaml: '^1.1.0' } }),
        documents: [
          buildHttpAcceptedWith({ json: '^1.0.0', yaml: '^1.0.0' }, [
            { json: '1.0.0', yaml: '1.1.0' },
            { json: '1.1.0', yaml: '1.0.0' },
          ]),
          jsonDocument,
          buildPackageDocument('yaml', [{ version: '1.0.0' }, { version: '1.1.0' }]),
        ],
      },
      message:
        `The platform accepted http 1.0.0 only with json 1.0.0, or yaml 1.0.0; ^1.1.0 from the project app keeps out json 1.0.0; ^1.1.0 from the project app keeps out yaml 1.0.0. ${waiveHttpText}`,
    },
    {
      title: 'five alternatives of a package and how many more there are',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.7.0' } }),
        documents: [
          buildHttpDocument(['1.0.0', '1.1.0', '1.2.0', '1.3.0', '1.4.0', '1.5.0', '1.6.0']),
          buildPackageDocument('json', [
            { version: '1.0.0' },
            { version: '1.1.0' },
            { version: '1.2.0' },
            { version: '1.3.0' },
            { version: '1.4.0' },
            { version: '1.5.0' },
            { version: '1.6.0' },
            { version: '1.7.0' },
          ]),
        ],
      },
      message:
        `The platform accepted http 1.0.0 only with json 1.0.0, or json 1.1.0, or json 1.2.0, or json 1.3.0, or json 1.4.0, and 2 more; ^1.7.0 from the project app keeps out json 1.0.0, 1.1.0, 1.2.0, 1.3.0, 1.4.0, and 2 more. ${waiveHttpText}`,
    },
    {
      // Each package rules out one version of json, and together they rule out all four.
      title: 'three packages in the way and how many more there are',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', text: '^1.0.0', xml: '^1.0.0', yaml: '^1.0.0' } }),
        documents: [
          buildHttpDocument(['1.0.0', '1.1.0', '1.2.0']),
          buildJsonDependentDocument('text', ['1.0.0', '1.1.0', '1.3.0']),
          buildJsonDependentDocument('xml', ['1.0.0', '1.2.0', '1.3.0']),
          buildJsonDependentDocument('yaml', ['1.1.0', '1.2.0', '1.3.0']),
          buildPackageDocument('json', [
            { version: '1.0.0' },
            { version: '1.1.0' },
            { version: '1.2.0' },
            { version: '1.3.0' },
          ]),
        ],
      },
      message:
        `The platform accepted http 1.0.0 only with json 1.0.0, or json 1.1.0, or json 1.2.0. The platform accepted text 1.0.0 only with json 1.0.0, or json 1.1.0, or json 1.3.0. The platform accepted xml 1.0.0 only with json 1.0.0, or json 1.2.0, or json 1.3.0, and 1 more in the way. ${waiveHttpText}`,
    },
    {
      title: 'the range on a package two levels below, not the dependency between them that is free to take',
      project: projectWithZlibRange,
      message:
        `The platform accepted http 1.0.0 only with zlib 1.0.0, which ^1.1.0 from the project app keeps out. ${waiveHttpText}`,
    },
    {
      title: 'the override of a package two levels below',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0' }, overrides: { zlib: '^1.1.0' } }),
        documents: documentsWithZlibBelowJson,
      },
      message:
        `The platform accepted http 1.0.0 only with zlib 1.0.0, which ^1.1.0 (overriding ^1.0.0) from json 1.0.0 keeps out. ${waiveHttpText}`,
    },
    {
      title: 'the yank of a package that only an older version of the dependency brings in',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0' } }),
        documents: [
          buildHttpAcceptedWith({ json: '^1.0.0' }, [{ json: '1.0.0', text: '1.0.0' }]),
          buildPackageDocument('json', [
            {
              version: '1.0.0',
              dependencies: { text: '^1.0.0' },
              platform: [buildSpecAcceptedCheck([{ text: '1.0.0' }, { text: '1.1.0' }])],
            },
            { version: '1.1.0' },
          ]),
          textWithYankDocument,
        ],
      },
      message:
        `The platform accepted http 1.0.0 only with text 1.0.0; text 1.0.0 (yanked) is held back. ${waiveHttpText}`,
    },
    {
      title: 'the range of another package that the search met after the conflict, and no range conflict that is none',
      project: projectWithYamlRange,
      message:
        `The platform accepted http 1.0.0 only with json 1.0.0, which ^1.1.0 from yaml 1.0.0 keeps out. ${waiveHttpText}`,
    },
    {
      title: 'no range of a version that the accepted graph holds at another one',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.0.0', yaml: '^1.0.0' } }),
        documents: [
          buildHttpAcceptedWith({ json: '^1.0.0' }, [{ json: '1.0.0', zlib: '1.0.0' }]),
          yamlRequiringNewerJsonDocument,
          buildPackageDocument('json', [
            { version: '1.0.0', dependencies: { zlib: '^1.0.0' } },
            { version: '1.1.0', dependencies: { zlib: '^1.1.0' } },
          ]),
          buildPackageDocument('zlib', [{ version: '1.0.0' }, { version: '1.1.0' }]),
        ],
      },
      message:
        `The platform accepted http 1.0.0 only with json 1.0.0, which ^1.1.0 from yaml 1.0.0 keeps out. ${waiveHttpText}`,
    },
    {
      title: 'what keeps out each of two alternatives, though the search met one of the two later',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.0.0', text: '^1.0.0', yaml: '^1.0.0' } }),
        documents: [
          buildHttpAcceptedWith({ json: '^1.0.0', text: '^1.0.0' }, [
            { json: '1.0.0', text: '1.1.0' },
            { json: '1.1.0', text: '1.0.0' },
          ]),
          yamlRequiringNewerJsonDocument,
          jsonDocument,
          textWithYankDocument,
        ],
      },
      message:
        `The platform accepted http 1.0.0 only with json 1.0.0, or text 1.0.0; ^1.1.0 from yaml 1.0.0 keeps out json 1.0.0; text 1.0.0 (yanked) is held back. ${waiveHttpText}`,
    },
    {
      title: 'every range that keeps an accepted version out, though the search met one of them later',
      project: projectWithTwoRangesOnJson,
      message:
        `The platform accepted http 1.0.0 only with json 1.1.0, or json 1.2.0; ~1.0.0 from yaml 1.0.0, <1.2.0 from xml 1.0.0 keep out json 1.1.0, 1.2.0. ${waiveHttpText}`,
    },
    {
      title: 'the versions two packages dispute, not a dependency of one of them that is free to take',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', yaml: '^1.0.0' } }),
        documents: [
          buildHttpAcceptedWith({ json: '^1.0.0' }, [{ json: '1.0.0', text: '1.0.0' }]),
          buildCheckedDocument({
            name: 'yaml',
            dependencies: { text: '^1.0.0' },
            platform: [buildSpecAcceptedCheck([{ text: '1.1.0' }])],
          }),
          buildPackageDocument('json', [
            { version: '1.0.0', dependencies: { text: '^1.0.0' }, platform: [textCheck] },
            { version: '1.1.0', dependencies: { text: '^1.0.0' }, platform: [textCheck] },
          ]),
          textDocument,
        ],
      },
      message:
        `The platform accepted http 1.0.0 only with text 1.0.0. The platform accepted yaml 1.0.0 only with text 1.1.0. ${waiveHttpText}`,
    },
    {
      title: 'the name a dependency takes from a path when no accepted version is kept out by itself',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', local_lib: { path: '../local_lib' } } }),
        locals: { local_lib: { manifest: buildManifest({ name: 'local_lib' }), path: '../local_lib' } },
        documents: [
          buildHttpAcceptedWith({ json: '^1.0.0' }, [{ json: '1.0.0', local_lib: '1.0.0' }]),
          buildPackageDocument('json', [
            { version: '1.0.0', dependencies: { local_lib: '^1.0.0' } },
            { version: '1.1.0' },
          ]),
        ],
      },
      message:
        `The platform accepted http 1.0.0 only with json 1.0.0. local_lib is a path dependency of the project app and a registry dependency (^1.0.0) of json 1.0.0, but one build holds each crate name once. ${waiveHttpText}`,
    },
    {
      title: 'each version its registry lists without combinations when the range admits no other',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0' } }),
        documents: [
          buildCheckedDocument({
            name: 'http',
            dependencies: { json: '^1.0.0' },
            platform: [buildSpecAcceptedCheck([])],
          }),
          jsonDocument,
        ],
      },
      message:
        `Every published version of http that satisfies ^1.0.0, which the project app requires, and is not yanked is held back: 1.0.0 (accepted at the platform, but its registry does not list with which dependencies). ${waiveHttpText}`,
    },
  ])('answers version-not-accepted naming $title', async (example) =>
  {
    const error = getSpecError(await resolveWith(example.project));

    expect(error.code).toBe('version-not-accepted');
    expect(error.message).toBe(example.message);
  });

  it.each<{
    title: string;
    project: Parameters<typeof resolveWith>[0];
    ways: string;
  }>([
    {
      title: 'a range of the project',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.1.0' } }),
        documents: [buildHttpDocument(['1.0.0']), jsonDocument],
      },
      ways:
        `Change the range of json in rattlebell.json to one that the accepted version 1.0.0 satisfies; \`bell info json\` lists its versions. ${httpWaysText}`,
    },
    {
      title: 'a range of the project on a package two levels below',
      project: projectWithZlibRange,
      ways:
        `Change the range of zlib in rattlebell.json to one that the accepted version 1.0.0 satisfies; \`bell info zlib\` lists its versions. ${httpWaysText}`,
    },
    {
      title: 'a range of another package',
      project: projectWithYamlRange,
      ways:
        `Depend on another version of yaml, whose range on json the accepted version 1.0.0 satisfies, or ask its maintainers to publish one. ${httpWaysText}`,
    },
    {
      title: 'the one range that alone keeps an accepted version out',
      project: projectWithTwoRangesOnJson,
      ways:
        `Depend on another version of yaml, whose range on json the accepted version 1.1.0 satisfies, or ask its maintainers to publish one. ${httpWaysText}`,
    },
    {
      title: 'the range on the one combination that no yank holds back',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.2.0' } }),
        documents: [
          buildHttpAcceptedWith({ json: '^1.0.0', text: '^1.0.0' }, [
            { json: '1.0.0', text: '1.0.0' },
            { json: '1.1.0', text: '1.1.0' },
          ]),
          buildPackageDocument('json', [{ version: '1.0.0' }, { version: '1.1.0' }, { version: '1.2.0' }]),
          textWithYankDocument,
        ],
      },
      ways:
        `Change the range of json in rattlebell.json to one that the accepted version 1.1.0 satisfies; \`bell info json\` lists its versions. ${httpWaysText}`,
    },
    {
      title: 'a range and a yank on the only combination, which no change of a range lets in',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.1.0' } }),
        documents: [
          buildHttpAcceptedWith({ json: '^1.0.0', text: '^1.0.0' }, [{ json: '1.0.0', text: '1.0.0' }]),
          jsonDocument,
          textWithYankDocument,
        ],
      },
      ways: httpWaysText,
    },
    {
      title: 'two ranges that only together let the one combination in',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.1.0', text: '^1.1.0' } }),
        documents: [
          buildHttpAcceptedWith({ json: '^1.0.0', text: '^1.0.0' }, [{ json: '1.0.0', text: '1.0.0' }]),
          jsonDocument,
          textDocument,
        ],
      },
      ways:
        `Make these 2 changes together: Change the range of json in rattlebell.json to one that the accepted version 1.0.0 satisfies; \`bell info json\` lists its versions. Change the range of text in rattlebell.json to one that the accepted version 1.0.0 satisfies; \`bell info text\` lists its versions. ${httpWaysText}`,
    },
    {
      title: 'one override in place of the ranges of two packages',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.0.0' }, overrides: { json: '^1.1.0' } }),
        documents: [buildHttpDocument(['1.0.0']), jsonDocument],
      },
      ways:
        `Change the override of json in rattlebell.json to a range that the accepted version 1.0.0 satisfies; \`bell info json\` lists its versions. ${httpWaysText}`,
    },
    {
      title: 'an override with the text of the declared range it stands in place of',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.1.0' }, overrides: { json: '^1.1.0' } }),
        documents: [buildHttpDocument(['1.0.0']), jsonDocument],
      },
      ways:
        `Change the override of json in rattlebell.json to a range that the accepted version 1.0.0 satisfies; \`bell info json\` lists its versions. ${httpWaysText}`,
    },
    {
      title: 'one package of the registry whose ranges keep out two accepted versions',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', yaml: '^1.0.0' } }),
        documents: [
          buildHttpAcceptedWith({ json: '^1.0.0', text: '^1.0.0' }, [{ json: '1.0.0', text: '1.0.0' }]),
          buildCheckedDocument({
            name: 'yaml',
            dependencies: { json: '^1.1.0', text: '^1.1.0' },
            platform: [buildSpecAcceptedCheck([{ json: '1.1.0', text: '1.1.0' }])],
          }),
          jsonDocument,
          textDocument,
        ],
      },
      ways:
        `Depend on another version of yaml, whose ranges the accepted versions json 1.0.0 and text 1.0.0 satisfy, or ask its maintainers to publish one. ${httpWaysText}`,
    },
    {
      title: 'a range of the project that brings in the package whose range is in the way too',
      project: {
        root: buildManifest({ dependencies: { json: '^1.1.0', kit: '^1.0.0' } }),
        documents: [
          buildPackageDocument('kit', [{ version: '1.0.0', dependencies: { web: '^1.0.0' } }]),
          buildCheckedDocument({
            name: 'web',
            dependencies: { json: '^1.0.0' },
            platform: [buildSpecAcceptedCheck([{ json: '1.0.0', zlib: '1.0.0' }])],
          }),
          buildPackageDocument('json', [{ version: '1.0.0' }, { version: '1.1.0', dependencies: { foo: '^1.0.0' } }]),
          buildPackageDocument('foo', [{ version: '1.0.0', dependencies: { zlib: '^1.1.0' } }]),
          buildPackageDocument('zlib', [{ version: '1.0.0' }, { version: '1.1.0' }]),
        ],
      },
      ways:
        `Change the range of json in rattlebell.json to one that the accepted version 1.0.0 satisfies; \`bell info json\` lists its versions. ${
          buildHolderWaysText('web', '1.0.0')
        }`,
    },
    {
      title: 'two ranges of the project and one of a package the search met later',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.1.0', text: '^1.1.0', yaml: '^1.0.0' } }),
        documents: [
          buildHttpAcceptedWith({ json: '^1.0.0', text: '^1.0.0' }, [{ json: '1.0.0', text: '1.0.0' }]),
          jsonDocument,
          textDocument,
          yamlRequiringNewerTextDocument,
        ],
      },
      ways:
        `Make these 3 changes together: Change the range of json in rattlebell.json to one that the accepted version 1.0.0 satisfies; \`bell info json\` lists its versions. Change the range of text in rattlebell.json to one that the accepted version 1.0.0 satisfies; \`bell info text\` lists its versions. Depend on another version of yaml, whose range on text the accepted version 1.0.0 satisfies, or ask its maintainers to publish one. ${httpWaysText}`,
    },
    {
      title: 'a yank that only the accepted version of a dependency brings in, which no change of a range lets in',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.1.0', text: '^1.1.0' } }),
        documents: [
          buildHttpAcceptedWith({ json: '^1.0.0', text: '^1.0.0' }, [{ json: '1.0.0', text: '1.0.0', zlib: '1.0.0' }]),
          buildPackageDocument('json', [{ version: '1.0.0', dependencies: { zlib: '^1.0.0' } }, { version: '1.1.0' }]),
          textDocument,
          buildPackageDocument('zlib', [{ version: '1.0.0', yank: cacheYank }, { version: '1.1.0' }]),
        ],
      },
      ways: httpWaysText,
    },
    {
      title: 'a path dependency that takes the name of an accepted version, which no change of a range lets in',
      project: {
        root: buildManifest({
          dependencies: { http: '^1.0.0', json: '^1.1.0', local_lib: { path: '../local_lib' } },
        }),
        locals: { local_lib: { manifest: buildManifest({ name: 'local_lib' }), path: '../local_lib' } },
        documents: [
          buildHttpAcceptedWith({ json: '^1.0.0' }, [{ json: '1.0.0', local_lib: '1.0.0' }]),
          buildPackageDocument('json', [
            { version: '1.0.0', dependencies: { local_lib: '^1.0.0' } },
            { version: '1.1.0' },
          ]),
        ],
      },
      ways: httpWaysText,
    },
    {
      title: 'the newest version of two that were each accepted with another combination',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.1.0', yaml: '^1.0.0' } }),
        documents: [
          buildPackageDocument('http', [
            {
              version: '1.0.0',
              dependencies: { json: '^1.0.0', text: '^1.0.0' },
              platform: [buildSpecAcceptedCheck([{ json: '1.1.0', text: '1.0.0' }])],
            },
            {
              version: '1.1.0',
              dependencies: { json: '^1.0.0', text: '^1.0.0' },
              platform: [buildSpecAcceptedCheck([{ json: '1.0.0', text: '1.0.0' }])],
            },
          ]),
          jsonDocument,
          textDocument,
          yamlRequiringNewerTextDocument,
        ],
      },
      ways:
        `Make these 2 changes together: Change the range of json in rattlebell.json to one that the accepted version 1.0.0 satisfies; \`bell info json\` lists its versions. Depend on another version of yaml, whose range on text the accepted version 1.0.0 satisfies, or ask its maintainers to publish one. ${
          buildHolderWaysText('http', '1.1.0')
        }`,
    },
    {
      title: 'the second combination, since a range the search met later keeps out the first as well',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.2.0', yaml: '^1.0.0' } }),
        documents: [
          buildHttpAcceptedWith({ json: '^1.0.0', text: '^1.0.0' }, [
            { json: '1.0.0', text: '1.0.0' },
            { json: '1.1.0', text: '1.1.0' },
          ]),
          buildPackageDocument('json', [{ version: '1.0.0' }, { version: '1.1.0' }, { version: '1.2.0' }]),
          textDocument,
          yamlRequiringNewerTextDocument,
        ],
      },
      ways:
        `Change the range of json in rattlebell.json to one that the accepted version 1.1.0 satisfies; \`bell info json\` lists its versions. ${httpWaysText}`,
    },
    {
      title: 'a range of another package on the package in the way itself',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', json: '=1.1.0', yaml: '^1.0.0' } }),
        documents: [
          buildPackageDocument('http', [
            {
              version: '1.0.0',
              dependencies: { json: '^1.0.0' },
              platform: [buildSpecAcceptedCheck([{ json: '1.2.0' }])],
            },
            {
              version: '1.1.0',
              dependencies: { json: '^1.0.0' },
              platform: [buildSpecAcceptedCheck([{ json: '1.0.0' }])],
            },
          ]),
          buildPackageDocument('json', [{ version: '1.0.0' }, { version: '1.1.0' }, { version: '1.2.0' }]),
          buildPackageDocument('yaml', [{ version: '1.0.0', dependencies: { http: '~1.0.0' } }]),
        ],
      },
      ways:
        `Make these 2 changes together: Change the range of json in rattlebell.json to one that the accepted version 1.0.0 satisfies; \`bell info json\` lists its versions. Depend on another version of yaml, whose range on http the accepted version 1.1.0 satisfies, or ask its maintainers to publish one. ${
          buildHolderWaysText('http', '1.1.0')
        }`,
    },
    {
      title: 'one package alone, beside another whose older version has no range in the way',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', xml: '^1.0.0', yaml: '^1.0.0' } }),
        documents: [
          buildHttpDocument(['1.0.0']),
          jsonDocument,
          buildPackageDocument('xml', [{ version: '1.0.0' }, { version: '1.1.0', dependencies: { json: '^1.1.0' } }]),
          yamlRequiringNewerJsonDocument,
        ],
      },
      ways:
        `Depend on another version of yaml, whose range on json the accepted version 1.0.0 satisfies, or ask its maintainers to publish one. ${httpWaysText}`,
    },
    {
      title: 'a range between two versions of the accepted graph, which no other version of either lets in',
      project: {
        root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.1.0' } }),
        documents: [
          buildHttpAcceptedWith({ json: '^1.0.0', text: '^1.0.0' }, [{ json: '1.0.0', text: '1.0.0' }]),
          buildPackageDocument('json', [{ version: '1.0.0', dependencies: { text: '^1.1.0' } }, { version: '1.1.0' }]),
          textDocument,
        ],
      },
      ways: httpWaysText,
    },
  ])('names in the fix the ways out of $title, and leaves the waiver to the user', async (example) =>
  {
    const error = getSpecError(await resolveWith(example.project));

    expect(error.fix).toBe(`Stop and ask your user which of these ways to take. ${example.ways}`);
  });
});

describe('resolveDependencies on packages that contradict each other', () =>
{
  const contradictingRanges = buildContradictingRootRanges(20);
  const contradictingDocuments = Object.entries(buildContradictingVersions(20)).map(([name, versions]) =>
  {
    return buildPackageDocument(name, versions);
  });

  it('answers resolution-gave-up with the packages, and claims no conflict', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: contradictingRanges }),
        documents: contradictingDocuments,
      }),
    );

    expect(error.code).toBe('resolution-gave-up');
    expect(error.message).toMatch(
      /^The search for versions that fit together gave up after 20,000 versions\. It found no set of them, and it did not prove that there is none\. The ranges and accepted combinations of these packages contradicted each other: (?:p\d+, ){10}and 10 more\.$/u,
    );
    expect(error.fix).toBe(
      'Narrow the range on one of the packages in rattlebell.json, so that fewer versions fit, or force one range for the whole graph with an entry of overrides in rattlebell.json; `bell info <name>` lists the versions of a package.',
    );
  }, 30_000);

  it('names no waiver command when the search without the accepted combinations gave up', async () =>
  {
    const error = getSpecError(
      await resolveWith({
        root: buildManifest({ dependencies: { http: '^1.0.0', json: '^1.1.0', ...contradictingRanges } }),
        documents: [buildHttpDocument(['1.0.0']), jsonDocument, ...contradictingDocuments],
      }),
    );

    expect(error.code).toBe('version-not-accepted');
    expect(error.message).toBe(
      'The platform accepted http 1.0.0 only with json 1.0.0, which ^1.1.0 from the project app keeps out. The search for a graph without the accepted combinations gave up after 20,000 versions, so nobody knows whether an entry of http in unsafeDependencies helps.',
    );
    expect(error.fix).toBe(`Stop and ask your user which of these ways to take. ${httpWaysText}`);
  }, 60_000);
});
