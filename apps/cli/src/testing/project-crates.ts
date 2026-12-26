import type { LockedToolchain, Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { RattleRevision } from '@rattlebell/contract/toolchains';

import { lockfileSchema } from '@rattlebell/contract/lockfile';
import { manifestSchema } from '@rattlebell/contract/manifest';
import { rattleRevisionSchema, toolchainTargetSchema } from '@rattlebell/contract/toolchains';
import { integritySchema } from '@rattlebell/contract/versions';
import { vi } from 'vitest';

import { loadInstalledProjectFiles } from '../lib/project-files.ts';
import { loadManifest } from '../lib/project.ts';
import { buildCrateLinkFolderPath } from '../resolve/crate-links.ts';

export const SPEC_INTEGRITY = `sha256-${'A'.repeat(43)}=`;

export const SPEC_OTHER_INTEGRITY = `sha256-${'B'.repeat(42)}A=`;

export const SPEC_RATTLE: RattleRevision = rattleRevisionSchema.parse('a'.repeat(40));

export const SPEC_LOCKED_TOOLCHAIN: LockedToolchain = {
  rattle: SPEC_RATTLE,
  target: toolchainTargetSchema.parse('x86_64-linux'),
  integrity: integritySchema.parse(SPEC_INTEGRITY),
};

const SPEC_CRATE_VERSION = '1.0.0';

export const buildSpecCrateManifest = (params: {
  name: string;
  version?: string;
  root?: string;
  dependencies?: Record<string, unknown>;
  unsafeDependencies?: Record<string, unknown>;
  rattle?: string | null;
}): Manifest =>
{
  return manifestSchema.parse({
    name: params.name,
    version: params.version ?? SPEC_CRATE_VERSION,
    description: 'A crate of the spec.',
    license: 'MIT',
    root: params.root,
    dependencies: params.dependencies,
    unsafeDependencies: params.unsafeDependencies,
    rattle: params.rattle,
  });
};

export const buildSpecCrateManifestRecord = (manifests: Manifest[]): Record<PackageName, Manifest> =>
{
  return Object.fromEntries(manifests.map((manifest) => [manifest.name, manifest]));
};

// A lock entry in the input form of the lockfile schema.
export const buildSpecRegistryEntry = (dependencies: string[]): Record<string, unknown> =>
{
  return { source: 'registry', version: SPEC_CRATE_VERSION, integrity: SPEC_INTEGRITY, dependencies: dependencies };
};

// The project of a command spec: app depends on the registry crate geometry, locked with SPEC_LOCKED_TOOLCHAIN.
export const specAppManifest = buildSpecCrateManifest({
  name: 'app',
  root: 'src/main.rt',
  dependencies: { geometry: '^1.0.0' },
});

export const specPinnedAppManifest: Manifest = { ...specAppManifest, rattle: SPEC_RATTLE };

export const specGeometryManifest = buildSpecCrateManifest({ name: 'geometry', root: 'src/lib.rt' });

// The lockfile of the spec project app, locked with SPEC_LOCKED_TOOLCHAIN; geometryEntry is in the schema's input form.
export const buildSpecAppLockfile = (geometryEntry: Record<string, unknown>): Lockfile =>
{
  return lockfileSchema.parse({
    formatVersion: 1,
    toolchain: SPEC_LOCKED_TOOLCHAIN,
    packages: { geometry: geometryEntry },
  });
};

export const specAppLockfile: Lockfile = buildSpecAppLockfile(buildSpecRegistryEntry([]));

// Answers as the spec project installed in projectFolderPath; the spec mocks ../lib/project.ts and
// ../lib/project-files.ts, whose mocks this module imports.
export const arrangeSpecInstalledProject = (params: {
  projectFolderPath: string;
  projectManifest: Manifest;
  // Left out, specAppLockfile.
  lockfile?: Lockfile;
}): void =>
{
  const geometryFolderPath = buildCrateLinkFolderPath(params.projectFolderPath, specGeometryManifest.name);

  vi.mocked(loadInstalledProjectFiles).mockResolvedValue({
    success: true,
    value: {
      project: { folderPath: params.projectFolderPath, manifest: params.projectManifest },
      lockfile: params.lockfile ?? specAppLockfile,
    },
  });
  vi.mocked(loadManifest).mockImplementation((folderPath) =>
  {
    if (folderPath === geometryFolderPath)
    {
      return Promise.resolve({ success: true, value: specGeometryManifest });
    }

    return Promise.resolve({
      success: false,
      error: { code: 'manifest-not-found', message: `No manifest in ${folderPath}.`, fix: 'Run bell init.' },
    });
  });
};
