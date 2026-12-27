import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';
import type { ProgramName } from '@rattlebell/contract/names';
import type { ProofPackage, ProofProjectResult } from '@rattlebell/proof-system/proof-project';
import type { BuiltProgram, ProofProject } from '@rattlebell/proof-system/proof-system';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { compilerTargetTexts } from '@rattlebell/contract/compilers';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { buildProofProject, listProgramNames } from '@rattlebell/proof-system/proof-project';

import type { CommandContext } from '../command.ts';
import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { ResolvedPackage } from '../resolve/published-package.ts';
import type { ReadyProgram } from '../resolve/published-program.ts';
import type { CompilerCommandText, CompilerRouteNative } from './host.ts';

import { loadFolderPrograms } from '../lib/crate-manifests.ts';
import { attemptFileSystemCall } from '../lib/file-system.ts';
import { downloadMissingTarballs } from '../lib/package-downloads.ts';
import { loadInstalledManifest } from '../lib/project.ts';
import { runInNewWorkFolder } from '../lib/work-folder.ts';
import { buildPrograms } from './project-build.ts';
import { openCompilerRun } from './project-run.ts';
import { installBuildToolchain } from './project-toolchain.ts';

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
};

// A dot name, which no package name can take, so it never meets a folder of the package store.
const WORK_FOLDER_PREFIX = '.program-build-';

const formatResolvedPackage = (resolved: ResolvedPackage): string =>
{
  return formatPackageVersionDisplayName(resolved.name, resolved.version.version);
};

// The user cannot mend the source of others. Where the registry serves no file either, another version is the one way
// left.
const formatSourceFix = (params: PublishedBuildParams): string =>
{
  const programs = params.resolved.programSet?.programs ?? [];
  const isEachServed = params.names.every((name) =>
  {
    return programs.some((program) => program.name === name && program.state === 'served');
  });

  return isEachServed
    ? `Run \`${params.commandText}\` on x86-64 Linux with AVX2, where the file runs that the platform proved.`
    : `Run \`${params.commandText}\` with another version of ${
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
  params: PublishedBuildParams,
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

// The crates of the build, each in its folder of the package store.
const loadPublishedProject = async (
  params: PublishedBuildParams,
  root: LockedRegistryVersion,
): Promise<BellResult<ProofProject>> =>
{
  const packages: ProofPackage[] = [];

  for (const version of [...params.resolved.dependencies, root])
  {
    const stored = await loadStoredPackage(params, version);

    if (!stored.success)
    {
      return stored;
    }

    packages.push(stored.value);
  }

  const rootFolderPath = params.context.store.getPackageFolderPath(root);
  const programs = await loadFolderPrograms(rootFolderPath);

  if (!programs.success)
  {
    return programs;
  }

  const built = buildProofProject({ rootName: root.name, packages: packages, programs: programs.value });

  return built.kind === 'built'
    ? { success: true, value: built.project }
    : { success: false, error: buildSourceMismatchError(params, formatProjectFault(built)) };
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

const addBuiltProgram = async (context: CommandContext, built: BuiltProgram): Promise<BellResult<ReadyProgram>> =>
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
  const path = await context.programs.addProgram({
    program: { name: built.name, integrity: integrity },
    sizeBytes: content.value.length,
    content: Readable.from([content.value]),
  });

  return path.success
    ? { success: true, value: { name: built.name, path: path.value, integrity: integrity, origin: 'built' } }
    : path;
};

const addNamedPrograms = async (
  params: PublishedBuildParams,
  builtPrograms: BuiltProgram[],
): Promise<BellResult<ReadyProgram[]>> =>
{
  const programs: ReadyProgram[] = [];

  for (const name of params.names)
  {
    const built = builtPrograms.find((program) => program.name === name);

    if (built === undefined)
    {
      throw new Error(`The build of ${formatResolvedPackage(params.resolved)} left no program ${name} of its source.`);
    }

    const added = await addBuiltProgram(params.context, built);

    if (!added.success)
    {
      return added;
    }

    programs.push(added.value);
  }

  return { success: true, value: programs };
};

// Builds from the source of the registry alone, and reads and writes no folder of the user. Every tarball is verified
// before the compiler reads one.
export const buildPublishedPrograms = async (params: PublishedBuildParams): Promise<BellResult<ReadyProgram[]>> =>
{
  const root: LockedRegistryVersion = {
    name: params.resolved.name,
    version: params.resolved.version.version,
    integrity: params.resolved.version.integrity,
  };
  const downloaded = await downloadMissingTarballs({
    context: params.context,
    versions: [root, ...params.resolved.dependencies],
  });

  if (!downloaded.success)
  {
    return downloaded;
  }

  const project = await loadPublishedProject(params, root);

  if (!project.success)
  {
    return project;
  }

  const missingProgramError = findMissingProgramError(params, project.value);

  if (missingProgramError !== null)
  {
    return { success: false, error: missingProgramError };
  }

  const compilerRun = await openCompilerRun({
    context: params.context,
    commandText: params.commandText,
    route: params.prepared.route,
    toolchain: params.prepared.toolchain,
    project: project.value,
    installToolchain: installBuildToolchain,
  });

  if (!compilerRun.success)
  {
    return compilerRun;
  }

  return runInNewWorkFolder({
    // Stands since the store holds the tarballs.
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
        ...compilerRun.value,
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
