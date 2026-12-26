import type { LockedCompilerToolchain, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';

import { compilerPinSchema } from '@rattlebell/contract/compilers';
import { buildSpecFoundationCompiler, SPEC_FOUNDATION_VERSION } from '@rattlebell/contract/compilers.fixtures';
import {
  SPEC_BUILD_ARCHIVE,
  SPEC_COMPILER_INTEGRITY,
  SPEC_PROOF_KIT_ARCHIVE,
} from '@rattlebell/contract/listed-toolchains.fixtures';
import { lockfileFormat2Schema } from '@rattlebell/contract/lockfile';
import { projectManifestSchema } from '@rattlebell/contract/manifest';
import { vi } from 'vitest';

import { loadInstalledProjectFiles } from '../lib/project-files.ts';
import { loadInstalledManifest } from '../lib/project.ts';
import { buildCrateLinkFolderPath } from '../resolve/crate-links.ts';

export const SPEC_INTEGRITY = `sha256-${'A'.repeat(43)}=`;

export const SPEC_PIN = compilerPinSchema.parse(`rattle-foundation@${SPEC_FOUNDATION_VERSION}`);

// What the lockfile holds for SPEC_PIN.
export const SPEC_LOCKED_TOOLCHAIN: LockedCompilerToolchain = {
  compiler: buildSpecFoundationCompiler(),
  compilerIntegrity: SPEC_COMPILER_INTEGRITY,
  buildIntegrity: SPEC_BUILD_ARCHIVE.integrity,
  proofKitIntegrity: SPEC_PROOF_KIT_ARCHIVE.integrity,
};

const SPEC_CRATE_VERSION = '1.0.0';

export const buildSpecCrateManifest = (params: {
  name: string;
  version?: string;
  root?: string;
  dependencies?: Record<string, unknown>;
  unsafeDependencies?: Record<string, unknown>;
  rattle?: string | null;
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
  });
};

// A lock entry in the input form of the lockfile schema.
export const buildSpecRegistryEntry = (dependencies: string[]): Record<string, unknown> =>
{
  return { source: 'registry', version: SPEC_CRATE_VERSION, integrity: SPEC_INTEGRITY, dependencies: dependencies };
};

// The project of a command spec: app pins SPEC_PIN and depends on the registry crate geometry.
export const specAppManifest = buildSpecCrateManifest({
  name: 'app',
  root: 'src/main.rt',
  dependencies: { geometry: '^1.0.0' },
  rattle: SPEC_PIN,
});

export const specGeometryManifest = buildSpecCrateManifest({ name: 'geometry', root: 'src/lib.rt' });

// The lockfile of the spec project app, locked with SPEC_LOCKED_TOOLCHAIN.
export const specAppLockfile: LockfileFormat2 = lockfileFormat2Schema.parse({
  formatVersion: 2,
  toolchain: SPEC_LOCKED_TOOLCHAIN,
  packages: { geometry: buildSpecRegistryEntry([]) },
});

// Answers as the spec project installed in projectFolderPath; the spec mocks ../lib/project.ts and
// ../lib/project-files.ts, whose mocks this module imports.
export const arrangeSpecInstalledProject = (params: {
  projectFolderPath: string;
  // Left out, specAppManifest.
  projectManifest?: ProjectManifest;
  // Left out, specAppLockfile.
  lockfile?: LockfileFormat2;
}): void =>
{
  const geometryFolderPath = buildCrateLinkFolderPath(params.projectFolderPath, specGeometryManifest.name);

  vi.mocked(loadInstalledProjectFiles).mockResolvedValue({
    success: true,
    value: {
      project: { folderPath: params.projectFolderPath, manifest: params.projectManifest ?? specAppManifest },
      lockfile: params.lockfile ?? specAppLockfile,
    },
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
