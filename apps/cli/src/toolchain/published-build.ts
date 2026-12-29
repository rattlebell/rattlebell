import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';
import type { ProgramName } from '@rattlebell/contract/names';
import type { ProofCrateSource } from '@rattlebell/proof-system/proof-crate';
import type { ProofProjectFault } from '@rattlebell/proof-system/proof-project';
import type { BuiltProgram, ProofProject } from '@rattlebell/proof-system/proof-system';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { compilerTargetTexts } from '@rattlebell/contract/compilers';
import { collectEachResult } from '@rattlebell/contract/errors';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { dependencyRules } from '@rattlebell/proof-system/package-rules';
import { loadProofProject } from '@rattlebell/proof-system/proof-crate';
import { listProgramNames } from '@rattlebell/proof-system/proof-project';

import type { CommandContext } from '../command.ts';
import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { ResolvedPackage } from '../resolve/published-package.ts';
import type { FindOtherWay, ReadyProgram } from '../resolve/published-program.ts';
import type { CompilerCommandText, CompilerRouteNative } from './host.ts';

import { toLockedBuild } from '../lib/compiler-store.ts';
import { attemptFileSystemCall } from '../lib/file-system.ts';
import { TOOLCHAIN_LIST_TEXT } from '../lib/offline.ts';
import { downloadMissingTarballs, findMissingTarballTexts } from '../lib/package-downloads.ts';
import { loadInstalledManifest } from '../lib/project.ts';
import { runInNewWorkFolder } from '../lib/work-folder.ts';
import { buildUnreadProjectError } from '../resolve/proof-project.ts';
import { formatResolvedPackage } from '../resolve/published-package.ts';
import { buildPrograms } from './project-build.ts';
import { openToolchainRun } from './project-run.ts';
import { findMissingArchiveTexts, installBuildToolchain } from './project-toolchain.ts';

// What a build needs of the machine and of the registry, settled before anything is downloaded.
export type PreparedBuild = {
  route: CompilerRouteNative;
  toolchain: LockedCompilerToolchain;
};

type PublishedBuildParams = {
  context: CommandContext;
  resolved: ResolvedPackage;
  // Of its program set.
  names: ProgramName[];
  prepared: PreparedBuild;
  commandText: CompilerCommandText;
  // The one of the command, so its text names the call of the person.
  findOtherWay: FindOtherWay;
};

// A dot name, which no package name can take, so it never meets a folder of the package store.
const WORK_FOLDER_PREFIX = '.program-build-';

// The user cannot mend the source of others. Where the registry serves no file either, another version is the one way
// left.
const formatSourceFix = (params: PublishedBuildParams): string =>
{
  const otherWay = params.findOtherWay(params.names, params.prepared.toolchain.compiler.target);

  if (otherWay !== null)
  {
    return otherWay.text;
  }

  // bell update -g takes names alone.
  const versionCommandText = params.commandText === 'bell update -g' ? 'bell add -g' : params.commandText;

  return `Run \`${versionCommandText}\` with another version of ${
    formatPackageDisplayName(params.resolved.name)
  }, written as <name>@<version>.`;
};

const buildSourceMismatchError = (params: PublishedBuildParams, fault: string): BellError =>
{
  return {
    code: 'manifest-mismatch',
    message: `The source of ${
      formatResolvedPackage(params.resolved)
    } does not fit what the registry says of it: ${fault}.`,
    fix: formatSourceFix(params),
  };
};

const formatProjectFault = (fault: ProofProjectFault): string =>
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
  params: PublishedBuildParams,
  version: LockedRegistryVersion,
): Promise<BellResult<ProofCrateSource>> =>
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

  return {
    success: true,
    value: { manifest: manifest.value, folderPath: folderPath, rules: dependencyRules },
  };
};

// The crates of the build, each in its folder of the package store.
const loadPublishedProject = async (
  params: PublishedBuildParams,
  rootVersion: LockedRegistryVersion,
): Promise<BellResult<ProofProject>> =>
{
  const dependencies = await collectEachResult(params.resolved.dependencies, (version) =>
  {
    return loadStoredPackage(params, version);
  });

  if (!dependencies.success)
  {
    return dependencies;
  }

  const root = await loadStoredPackage(params, rootVersion);

  if (!root.success)
  {
    return root;
  }

  const loaded = await loadProofProject({ root: root.value, dependencies: dependencies.value });

  if (loaded.kind === 'built')
  {
    return { success: true, value: loaded.project };
  }

  return {
    success: false,
    error: loaded.kind === 'unread'
      ? buildUnreadProjectError(loaded)
      : buildSourceMismatchError(params, formatProjectFault(loaded)),
  };
};

const findMissingProgramError = (params: PublishedBuildParams, project: ProofProject): BellError | null =>
{
  const sourceNames = listProgramNames(project);
  const missingName = params.names.find((name) => !sourceNames.includes(name));

  if (missingName === undefined)
  {
    return null;
  }

  return {
    code: 'program-not-found',
    message: `The source of ${formatResolvedPackage(params.resolved)} holds no program ${missingName}.`,
    fix: formatSourceFix(params),
  };
};

const addBuiltProgram = async (
  params: PublishedBuildParams,
  built: BuiltProgram,
): Promise<BellResult<ReadyProgram>> =>
{
  const content = await attemptFileSystemCall({
    action: 'read the program',
    path: built.filePath,
    call: () => readFile(built.filePath),
  });

  if (!content.success)
  {
    return content;
  }

  const integrity = computeIntegrity(content.value);
  const path = await params.context.programs.addProgram({
    program: { name: built.name, integrity: integrity },
    sizeBytes: content.value.length,
    content: Readable.from([content.value]),
  });

  if (!path.success)
  {
    return path;
  }

  return {
    success: true,
    value: {
      name: built.name,
      path: path.value,
      integrity: integrity,
      target: params.prepared.toolchain.compiler.target,
      origin: 'built',
    },
  };
};

const addNamedPrograms = (
  params: PublishedBuildParams,
  builtPrograms: BuiltProgram[],
): Promise<BellResult<ReadyProgram[]>> =>
{
  return collectEachResult(params.names, async (name) =>
  {
    const built = builtPrograms.find((program) => program.name === name);

    if (built === undefined)
    {
      throw new Error(`The build of ${formatResolvedPackage(params.resolved)} left no program ${name} of its source.`);
    }

    return addBuiltProgram(params, built);
  });
};

const getRootVersion = (resolved: ResolvedPackage): LockedRegistryVersion =>
{
  return { name: resolved.name, version: resolved.version.version, integrity: resolved.version.integrity };
};

const listSourceVersions = (resolved: ResolvedPackage): LockedRegistryVersion[] =>
{
  return [getRootVersion(resolved), ...resolved.dependencies];
};

// What an error calls each piece of the build this machine lacks, for a run that downloads none.
export const findMissingBuildTexts = async (params: {
  context: Pick<CommandContext, 'store' | 'compilers'>;
  resolved: ResolvedPackage;
  // null where the list of the toolchains, which says which one builds, is not stored either.
  toolchain: LockedCompilerToolchain | null;
}): Promise<string[]> =>
{
  const tarballTexts = await findMissingTarballTexts(params.context.store, listSourceVersions(params.resolved));
  const toolchainTexts = params.toolchain === null
    ? [TOOLCHAIN_LIST_TEXT]
    : await findMissingArchiveTexts(params.context.compilers, toLockedBuild(params.toolchain));

  return [...tarballTexts, ...toolchainTexts];
};

// Builds from the source of the registry alone, and reads and writes no folder of the user. Every tarball is verified
// before the compiler reads one.
export const buildPublishedPrograms = async (params: PublishedBuildParams): Promise<BellResult<ReadyProgram[]>> =>
{
  const downloaded = await downloadMissingTarballs({
    context: params.context,
    versions: listSourceVersions(params.resolved),
  });

  if (!downloaded.success)
  {
    return downloaded;
  }

  const project = await loadPublishedProject(params, getRootVersion(params.resolved));

  if (!project.success)
  {
    return project;
  }

  const missingProgramError = findMissingProgramError(params, project.value);

  if (missingProgramError !== null)
  {
    return { success: false, error: missingProgramError };
  }

  const toolchainRun = await openToolchainRun({
    context: params.context,
    commandText: params.commandText,
    route: params.prepared.route,
    key: toLockedBuild(params.prepared.toolchain),
    loadToolchain: installBuildToolchain,
  });

  if (!toolchainRun.success)
  {
    return toolchainRun;
  }

  return runInNewWorkFolder({
    parentFolderPath: params.context.store.rootFolderPath,
    prefix: WORK_FOLDER_PREFIX,
    run: async (workFolderPath) =>
    {
      params.context.report({
        kind: 'activity',
        label: `Compiling ${formatPackageDisplayName(params.resolved.name)} for release`,
        progress: null,
      });

      const built = await buildPrograms({
        proofSystem: toolchainRun.value.proofSystem,
        run: { ...toolchainRun.value.run, project: project.value },
        mode: 'release',
        workFolderPath: workFolderPath,
        sourcesText: `the source of ${formatResolvedPackage(params.resolved)} with the toolchain for ${
          compilerTargetTexts[params.prepared.toolchain.compiler.target]
        }`,
        rejectedFix: formatSourceFix(params),
        failedBuildFix: null,
      });

      return built.success ? addNamedPrograms(params, built.value.programs) : built;
    },
    // It harms nothing, and the sweep of a later build takes it.
    reportLeftover: () => null,
  });
};
