import type { BellResult } from '@rattlebell/contract/errors';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { PackageRules } from '@rattlebell/proof-system/package-rules';
import type { ProofCrateSource } from '@rattlebell/proof-system/proof-crate';
import type { CrateFolder, PackageEntries, PackagePrograms, ProofCrate } from '@rattlebell/proof-system/proof-system';

import { collectEachResult } from '@rattlebell/contract/errors';
import { listSortedPackageEntries } from '@rattlebell/contract/names';
import { loadProgramFolders } from '@rattlebell/proof-system/package-programs';
import { dependencyRules, projectRules } from '@rattlebell/proof-system/package-rules';
import { loadProofCrate, loadProofPrograms } from '@rattlebell/proof-system/proof-crate';

import type { LinkedFolder } from './links.ts';
import type { InstalledProjectFiles } from './project-files.ts';

import { buildCrateLinkFolderPath } from '../resolve/crate-links.ts';
import { buildNotInstalledError, findInstallFault } from '../resolve/installed-packages.ts';
import { attemptFileSystemCall } from './file-system.ts';
import { linkTargetToLinkedFolder, loadCrateLinkTargets } from './links.ts';
import { loadInstalledProjectFiles } from './project-files.ts';
import { loadInstalledManifest, loadPathManifest } from './project.ts';

export type InstalledCrates = InstalledProjectFiles & {
  // The crate of the project itself.
  root: ProofCrate;
  // By the name the lockfile gives each, which the manifest in its folder may contradict.
  crates: Record<PackageName, ProofCrate>;
  // Of the project itself; those of a crate below it are no part of the project.
  programs: PackagePrograms;
};

export const loadPackageCrate = (params: ProofCrateSource): Promise<BellResult<ProofCrate>> =>
{
  return attemptFileSystemCall({
    action: 'read the internal crates of',
    path: params.folderPath,
    call: () => loadProofCrate(params),
  });
};

const PROGRAMS_ACTION = 'read the programs of';

export const loadPackagePrograms = (
  crate: ProofCrate,
  rules: PackageRules,
): Promise<BellResult<PackagePrograms>> =>
{
  return attemptFileSystemCall({
    action: PROGRAMS_ACTION,
    path: crate.folderPath,
    call: () => loadProofPrograms(crate, rules),
  });
};

// The programs of the folder a person works in, without a read of any source.
export const loadFolderPrograms = (
  folderPath: string,
): Promise<BellResult<PackageEntries<CrateFolder<ProgramName>>>> =>
{
  return attemptFileSystemCall({
    action: PROGRAMS_ACTION,
    path: folderPath,
    call: () => loadProgramFolders(folderPath, projectRules),
  });
};

// In the order of the names, up to the first failure.
const loadEachPackage = async <TFrom, TLoaded>(
  packages: Record<PackageName, TFrom>,
  loadPackage: (name: PackageName, from: TFrom) => Promise<BellResult<TLoaded>>,
): Promise<BellResult<Record<PackageName, TLoaded>>> =>
{
  const entries = await collectEachResult(
    listSortedPackageEntries(packages),
    async ([name, from]): Promise<BellResult<[PackageName, TLoaded]>> =>
    {
      const loaded = await loadPackage(name, from);

      return loaded.success ? { success: true, value: [name, loaded.value] } : loaded;
    },
  );

  return entries.success ? { success: true, value: Object.fromEntries(entries.value) } : entries;
};

// The manifest of each crate the lockfile locks, read through its link in the project.
const loadCrateManifests = (
  files: InstalledProjectFiles,
  rerunCommandLine: string,
): Promise<BellResult<Record<PackageName, ProjectManifest>>> =>
{
  return loadEachPackage(files.lockfile.packages, async (name, lockedPackage) =>
  {
    const linkFolderPath = buildCrateLinkFolderPath(files.project.folderPath, name);
    const manifest = lockedPackage.source === 'registry'
      ? await loadInstalledManifest(linkFolderPath)
      : await loadPathManifest(linkFolderPath);

    if (!manifest.success && manifest.error.code === 'manifest-not-found')
    {
      return {
        success: false,
        error: buildNotInstalledError({
          message: `The crate ${name} is not installed: its link ${linkFolderPath} holds no rattlebell.json.`,
          projectFolderPath: files.project.folderPath,
          rerunCommandLine: rerunCommandLine,
        }),
      };
    }

    return manifest;
  });
};

const loadLockedCrates = (
  projectFolderPath: string,
  manifests: Record<PackageName, ProjectManifest>,
): Promise<BellResult<Record<PackageName, ProofCrate>>> =>
{
  return loadEachPackage(manifests, (name, manifest) =>
  {
    return loadPackageCrate({
      manifest: manifest,
      folderPath: buildCrateLinkFolderPath(projectFolderPath, name),
      rules: dependencyRules,
    });
  });
};

// The files, the crate, and the programs of the nearest project upward and each crate its lockfile locks, read through
// its link in the project; rerunCommandLine is the command a fix runs after the install. It ends with not-installed
// where a link leads to another source than the lockfile names.
export const loadInstalledCrates = async (
  startFolderPath: string,
  rerunCommandLine: string,
): Promise<BellResult<InstalledCrates>> =>
{
  const files = await loadInstalledProjectFiles(startFolderPath, rerunCommandLine);

  if (!files.success)
  {
    return files;
  }

  const { project, lockfile } = files.value;
  const linkTargets = await loadCrateLinkTargets(project.folderPath);

  if (!linkTargets.success)
  {
    return linkTargets;
  }

  const linkedFolders = new Map(linkTargets.value.map((target): [string, LinkedFolder] =>
  {
    return [target.linkName, linkTargetToLinkedFolder(project.folderPath, target)];
  }));
  // Before any manifest is read, so a stale link never surfaces as a broken manifest.
  const installFault = findInstallFault({
    projectFolderPath: project.folderPath,
    lockfile: lockfile,
    linkedFolders: linkedFolders,
    rerunCommandLine: rerunCommandLine,
  });

  if (installFault !== null)
  {
    return { success: false, error: installFault };
  }

  // Every one before any source, so a broken manifest is named first.
  const manifests = await loadCrateManifests(files.value, rerunCommandLine);

  if (!manifests.success)
  {
    return manifests;
  }

  const crates = await loadLockedCrates(project.folderPath, manifests.value);

  if (!crates.success)
  {
    return crates;
  }

  const root = await loadPackageCrate({
    manifest: project.manifest,
    folderPath: project.folderPath,
    rules: projectRules,
  });

  if (!root.success)
  {
    return root;
  }

  const programs = await loadPackagePrograms(root.value, projectRules);

  if (!programs.success)
  {
    return programs;
  }

  return {
    success: true,
    value: {
      project: project,
      lockfile: lockfile,
      root: root.value,
      crates: crates.value,
      programs: programs.value,
    },
  };
};
