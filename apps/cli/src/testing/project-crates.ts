import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';

import type { Project } from '../lib/project.ts';

import { lockfileFormat2Schema } from '@rattlebell/contract/lockfile';
import { projectManifestSchema } from '@rattlebell/contract/manifest';
import { integritySchema } from '@rattlebell/contract/versions';
import { vi } from 'vitest';

import { loadInstalledProjectFiles } from '../lib/project-files.ts';
import { loadInstalledManifest, loadProject } from '../lib/project.ts';
import { buildCrateLinkFolderPath } from '../resolve/crate-links.ts';
import { SPEC_PIN, specLockedMacBuild, specLockedRelease } from './compiler-release.ts';

export const SPEC_INTEGRITY = integritySchema.parse(`sha256-${'A'.repeat(43)}=`);

const SPEC_CRATE_VERSION = '1.0.0';

export const buildSpecCrateManifest = (params: {
  name: string;
  version?: string;
  root?: string;
  dependencies?: Record<string, unknown>;
  unsafeDependencies?: Record<string, unknown>;
  rattle?: string | null;
  scripts?: Record<string, string>;
}): ProjectManifest =>
{
  return projectManifestSchema.parse({
    name: params.name,
    version: params.version ?? SPEC_CRATE_VERSION,
    description: 'A crate of the spec.',
    license: 'MIT',
    root: params.root,
    dependencies: params.dependencies,
    unsafeDependencies: params.unsafeDependencies,
    rattle: params.rattle,
    scripts: params.scripts,
  });
};

// A lock entry in the input form of the lockfile schema.
export const buildSpecRegistryEntry = (
  dependencies: string[],
  version: string = SPEC_CRATE_VERSION,
): Record<string, unknown> =>
{
  return { source: 'registry', version: version, integrity: SPEC_INTEGRITY, dependencies: dependencies };
};

// The project of a command spec: app pins SPEC_PIN and depends on the registry crate geometry.
export const specAppManifest = buildSpecCrateManifest({
  name: 'app',
  root: 'src/main.rt',
  dependencies: { geometry: '^1.0.0' },
  rattle: SPEC_PIN,
});

export const specGeometryManifest = buildSpecCrateManifest({ name: 'geometry', root: 'src/lib.rt' });

// The lockfile of the spec project app, which locks specLockedRelease.
export const specAppLockfile: LockfileFormat2 = lockfileFormat2Schema.parse({
  formatVersion: 2,
  toolchain: specLockedRelease,
  packages: { geometry: buildSpecRegistryEntry([]) },
});

// The same after a pull that moved geometry to a later version.
export const specPulledAppLockfile: LockfileFormat2 = lockfileFormat2Schema.parse({
  ...specAppLockfile,
  packages: { geometry: buildSpecRegistryEntry([], '1.2.0') },
});

// The same once the project asked for the toolchain of a Mac.
export const specAppMacLockfile: LockfileFormat2 = {
  formatVersion: 3,
  toolchain: specLockedRelease,
  macToolchain: specLockedMacBuild,
  packages: specAppLockfile.packages,
};

// Answers as the spec project installed in projectFolderPath; the spec mocks ../lib/project.ts and
// ../lib/project-files.ts, whose mocks this module imports.
export const arrangeSpecInstalledProject = (params: {
  projectFolderPath: string;
  projectManifest: ProjectManifest;
  lockfile: LockfileFormat2;
}): void =>
{
  const geometryFolderPath = buildCrateLinkFolderPath(params.projectFolderPath, specGeometryManifest.name);

  const project: Project = { folderPath: params.projectFolderPath, manifest: params.projectManifest };

  vi.mocked(loadProject).mockResolvedValue({ success: true, value: project });
  vi.mocked(loadInstalledProjectFiles).mockResolvedValue({
    success: true,
    value: { project: project, lockfile: params.lockfile },
  });
  vi.mocked(loadInstalledManifest).mockImplementation((folderPath) =>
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
