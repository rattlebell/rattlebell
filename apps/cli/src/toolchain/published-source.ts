import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { ProofPackage, ProofProjectResult } from '@rattlebell/proof-system/proof-project';
import type { InstalledToolchain, ProofProject } from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { CompilerCommandText, CompilerRoute } from './host.ts';
import type { SourcesTexts } from './project-build.ts';
import type { CompilerRun } from './project-run.ts';

import { compilerTargetTexts } from '@rattlebell/contract/compilers';
import { collectEachResult } from '@rattlebell/contract/errors';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { buildProofProject } from '@rattlebell/proof-system/proof-project';

import { toLockedBuild } from '../lib/compiler-store.ts';
import { loadFolderPrograms } from '../lib/crate-manifests.ts';
import { downloadMissingTarballs } from '../lib/package-downloads.ts';
import { loadInstalledManifest } from '../lib/project.ts';
import { runInNewWorkFolder } from '../lib/work-folder.ts';
import { openToolchainRun } from './project-run.ts';
import { installBuildToolchain } from './project-toolchain.ts';

type PublishedProjectParams = {
  context: CommandContext;
  commandText: CompilerCommandText;
  root: LockedRegistryVersion;
  // Every package below the root.
  dependencies: LockedRegistryVersion[];
  // What a person can do about a source that does not fit, as a sentence.
  sourceFix: string;
};

// A dot name, which no package name can take, so it never meets a folder of the package store.
const WORK_FOLDER_PREFIX = '.program-build-';

// The user cannot mend the source of others, so another version is the way that is always left.
export const formatOtherVersionFix = (commandText: CompilerCommandText, name: PackageName): string =>
{
  // bell update -g takes names alone.
  const versionCommandText = commandText === 'bell update -g' ? 'bell add -g' : commandText;

  return `Run \`${versionCommandText}\` with another version of ${
    formatPackageDisplayName(name)
  }, written as <name>@<version>.`;
};

export const buildPublishedSourcesTexts = (params: {
  root: LockedRegistryVersion;
  target: CompilerTarget;
  // What a person can do where the compiler rejects the source, as a sentence.
  sourceFix: string;
}): SourcesTexts =>
{
  return {
    sourcesText: `the source of ${
      formatPackageVersionDisplayName(params.root.name, params.root.version)
    } with the toolchain for ${compilerTargetTexts[params.target]}`,
    rejectedFix: params.sourceFix,
  };
};

const buildSourceMismatchError = (params: PublishedProjectParams, fault: string): BellError =>
{
  return {
    code: 'manifest-mismatch',
    message: `The source of ${
      formatPackageVersionDisplayName(params.root.name, params.root.version)
    } does not fit what the registry says of it: ${fault}.`,
    fix: params.sourceFix,
  };
};

const formatProjectFault = (fault: Exclude<ProofProjectResult, { kind: 'built'; }>): string =>
{
  switch (fault.kind)
  {
    case 'package-missing':
      return `${formatPackageDisplayName(fault.dependentName)} depends on ${
        formatPackageDisplayName(fault.name)
      }, which the registry does not list`;
    case 'cycle':
      return `packages depend on each other in a cycle, ${fault.names.map(formatPackageDisplayName).join(' → ')}`;
    case 'package-unreached':
      return `no package depends on ${formatPackageDisplayName(fault.name)}, which the registry lists`;
  }
};

const loadStoredPackage = async (
  params: PublishedProjectParams,
  version: LockedRegistryVersion,
): Promise<BellResult<ProofPackage>> =>
{
  const folderPath = params.context.store.getPackageFolderPath(version);
  const manifest = await loadInstalledManifest(folderPath);

  if (!manifest.success)
  {
    // The archive was whole when it came, so a new download mends the folder.
    return {
      success: false,
      error: {
        ...manifest.error,
        fix: `Delete ${folderPath}, then run \`${params.commandText}\` again, which downloads the package anew.`,
      },
    };
  }

  const { name: foundName, version: foundVersion } = manifest.value;

  if (foundName !== version.name || foundVersion !== version.version)
  {
    const fault = `${MANIFEST_FILE_NAME} of ${formatPackageVersionDisplayName(version.name, version.version)} names ${
      formatPackageVersionDisplayName(foundName, foundVersion)
    }`;

    return { success: false, error: buildSourceMismatchError(params, fault) };
  }

  return { success: true, value: { manifest: manifest.value, folderPath: folderPath } };
};

// The crates of a published version, each in its folder of the package store, with the programs of the root. Downloads
// the tarballs the store lacks, each verified before anything reads it, and neither reads nor writes a folder of the
// user.
export const loadPublishedProject = async (params: PublishedProjectParams): Promise<BellResult<ProofProject>> =>
{
  const downloaded = await downloadMissingTarballs({
    context: params.context,
    versions: [params.root, ...params.dependencies],
  });

  if (!downloaded.success)
  {
    return downloaded;
  }

  const packages = await collectEachResult([...params.dependencies, params.root], (version) =>
  {
    return loadStoredPackage(params, version);
  });

  if (!packages.success)
  {
    return packages;
  }

  const programs = await loadFolderPrograms(params.context.store.getPackageFolderPath(params.root));

  if (!programs.success)
  {
    return programs;
  }

  const built = buildProofProject({
    rootName: params.root.name,
    packages: packages.value,
    programs: programs.value,
  });

  return built.kind === 'built'
    ? { success: true, value: built.project }
    : { success: false, error: buildSourceMismatchError(params, formatProjectFault(built)) };
};

// Lends one run on the project a new work folder below the store, which goes with the run, so no answer rests on what an
// earlier one left. Downloads the toolchain where the store lacks it.
export const runInPublishedBuild = async <T>(params: {
  context: CommandContext;
  commandText: CompilerCommandText;
  route: CompilerRoute;
  toolchain: LockedCompilerToolchain;
  project: ProofProject;
  run: (compilerRun: CompilerRun<InstalledToolchain>, workFolderPath: string) => Promise<BellResult<T>>;
}): Promise<BellResult<T>> =>
{
  const toolchainRun = await openToolchainRun({
    context: params.context,
    commandText: params.commandText,
    route: params.route,
    key: toLockedBuild(params.toolchain),
    loadToolchain: installBuildToolchain,
  });

  if (!toolchainRun.success)
  {
    return toolchainRun;
  }

  const compilerRun: CompilerRun<InstalledToolchain> = {
    proofSystem: toolchainRun.value.proofSystem,
    run: { ...toolchainRun.value.run, project: params.project },
  };

  return runInNewWorkFolder({
    parentFolderPath: params.context.store.rootFolderPath,
    prefix: WORK_FOLDER_PREFIX,
    run: (workFolderPath) => params.run(compilerRun, workFolderPath),
    // It harms nothing, and the sweep of a later build takes it.
    reportLeftover: () => null,
  });
};
