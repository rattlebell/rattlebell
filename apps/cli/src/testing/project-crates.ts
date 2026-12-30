import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageManifest } from '@rattlebell/proof-system/proof-project';
import type { ProofCrate, ProofProject } from '@rattlebell/proof-system/proof-system';

import type { LockedPackageSource } from '../lib/installed-packages.ts';
import type { Project } from '../lib/project.ts';

import { compilerPinSchema } from '@rattlebell/contract/compilers';
import { SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';
import { lockfileFormat2Schema } from '@rattlebell/contract/lockfile';
import { projectManifestSchema } from '@rattlebell/contract/manifest';
import { packageNameSchema } from '@rattlebell/contract/names';
import { integritySchema } from '@rattlebell/contract/versions';
import { noPackagePrograms } from '@rattlebell/proof-system/package/programs';
import { dependencyRules } from '@rattlebell/proof-system/package/rules';
import { buildSpecCrate } from '@rattlebell/proof-system/proof-crate.fixtures';
import { buildProofProject, readManifestCrate } from '@rattlebell/proof-system/proof-project';
import { vi } from 'vitest';

import { loadInstalledProjectFiles } from '../lib/project-files.ts';
import { loadInstalledManifest, loadPathManifest, loadProject } from '../lib/project.ts';
import { buildCrateLinkFolderPath } from '../resolve/crate-links.ts';
import { specLockedMacBuild, specLockedRelease, specLockedTestingRelease } from './compiler-release.ts';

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

// The lockfile of a spec project that locks specLockedRelease, with lock entries in the input form of the schema.
export const buildSpecAppLockfile = (packages: Record<string, unknown>): LockfileFormat2 =>
{
  return lockfileFormat2Schema.parse({ formatVersion: 2, toolchain: specLockedRelease, packages: packages });
};

// The one of the spec project app.
export const specAppLockfile = buildSpecAppLockfile({ geometry: buildSpecRegistryEntry([]) });

// The same after a pull that moved geometry to a later version.
export const specPulledAppLockfile = buildSpecAppLockfile({ geometry: buildSpecRegistryEntry([], '1.2.0') });

// The same once the project asked for the toolchain of a Mac.
export const specAppMacLockfile: LockfileFormat2 = {
  formatVersion: 3,
  toolchain: specLockedRelease,
  macToolchain: specLockedMacBuild,
  packages: specAppLockfile.packages,
};

// The pin and the lockfile of the same project once it moved to the first release that runs tests.
export const specTestingPin = compilerPinSchema.parse('rattle-foundation@0.1.0-preview.4');

export const specTestingAppLockfile: LockfileFormat2 = {
  ...specAppLockfile,
  toolchain: specLockedTestingRelease,
};

// The crate of a package without internal crates, for a spec that writes no file.
export const buildSpecManifestCrate = (manifest: PackageManifest, folderPath: string): ProofCrate =>
{
  return buildSpecCrate(manifest.name, { ...readManifestCrate(manifest), folderPath: folderPath });
};

const SPEC_INSTALLED_FOLDER_PATH = '/work/app';

// As lib/installed-packages.ts lists a package behind its link in the project.
export const buildSpecLockedPackage = (params: {
  projectFolderPath: string;
  lockedName: string;
  manifest: ProjectManifest;
}): LockedPackageSource =>
{
  const lockedName = packageNameSchema.parse(params.lockedName);

  return {
    lockedName: lockedName,
    source: {
      manifest: params.manifest,
      folderPath: buildCrateLinkFolderPath(params.projectFolderPath, lockedName),
      rules: dependencyRules,
    },
  };
};

// The locked packages of a project in SPEC_INSTALLED_FOLDER_PATH, in the order given.
export const buildSpecLockedPackages = (
  // By the name the lockfile gives each.
  lockedManifests: Record<string, ProjectManifest>,
): LockedPackageSource[] =>
{
  return Object.entries(lockedManifests).map(([lockedName, manifest]) =>
  {
    return buildSpecLockedPackage({
      projectFolderPath: SPEC_INSTALLED_FOLDER_PATH,
      lockedName: lockedName,
      manifest: manifest,
    });
  });
};

// The project in SPEC_INSTALLED_FOLDER_PATH as loadProofProject answers it where no package holds a file.
export const buildSpecInstalledProject = (
  projectManifest: ProjectManifest,
  lockedManifests: ProjectManifest[],
): ProofProject =>
{
  const lockedPackages = buildSpecLockedPackages(
    Object.fromEntries(lockedManifests.map((manifest) => [manifest.name, manifest])),
  );
  const built = buildProofProject({
    root: buildSpecManifestCrate(projectManifest, SPEC_INSTALLED_FOLDER_PATH),
    programs: noPackagePrograms,
    dependencies: lockedPackages.map(({ source }) => buildSpecManifestCrate(source.manifest, source.folderPath)),
  });

  if (built.kind !== 'built')
  {
    throw new Error(`The project of the spec has the fault ${built.kind}.`);
  }

  return built.project;
};

// Answers as the spec project installed in projectFolderPath; the spec mocks ../lib/project.ts and
// ../lib/project-files.ts, whose mocks this module imports.
export const arrangeSpecInstalledProject = (params: {
  projectFolderPath: string;
  projectManifest: ProjectManifest;
  lockfile: LockfileFormat2;
  // Of the crates its links lead to, by the name of the link, which is the one in the lockfile.
  crateManifests: Record<string, ProjectManifest>;
}): void =>
{
  const manifestsByFolderPath = new Map(
    Object.entries(params.crateManifests).map(([name, manifest]) =>
    {
      return [buildCrateLinkFolderPath(params.projectFolderPath, packageNameSchema.parse(name)), manifest] as const;
    }),
  );
  const loadCrateManifest = (folderPath: string): ReturnType<typeof loadInstalledManifest> =>
  {
    const manifest = manifestsByFolderPath.get(folderPath);

    if (manifest !== undefined)
    {
      return Promise.resolve({ success: true, value: manifest });
    }

    return Promise.resolve({
      success: false,
      error: { code: 'manifest-not-found', message: `No manifest in ${folderPath}.`, fix: 'Run bell init.' },
    });
  };

  const project: Project = { folderPath: params.projectFolderPath, manifest: params.projectManifest };

  vi.mocked(loadProject).mockResolvedValue({ success: true, value: project });
  vi.mocked(loadInstalledProjectFiles).mockResolvedValue({
    success: true,
    value: { project: project, lockfile: params.lockfile },
  });
  vi.mocked(loadInstalledManifest).mockImplementation(loadCrateManifest);
  vi.mocked(loadPathManifest).mockImplementation(loadCrateManifest);
};
