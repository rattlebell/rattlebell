import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';
import type { ProgramName } from '@rattlebell/contract/names';
import type { BuiltProgram, ProofProject, UnpackedToolchain } from '@rattlebell/proof-system/proof-system';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { compilerTargetTexts } from '@rattlebell/contract/compilers';
import { collectEachResult } from '@rattlebell/contract/errors';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { listProgramNames } from '@rattlebell/proof-system/proof-project';

import type { CommandContext } from '../command.ts';
import type { ResolvedPackage } from '../resolve/published-package.ts';
import type { FindOtherWay, ReadyProgram } from '../resolve/published-program.ts';
import type { CompilerCommandText, CompilerRouteNative } from './host.ts';

import { toLockedBuild } from '../lib/compiler-store.ts';
import { attemptFileSystemCall } from '../lib/file-system.ts';
import { runInStoreWorkFolder } from '../lib/work-folder.ts';
import { formatResolvedPackage } from '../resolve/published-package.ts';
import { buildPrograms } from './project-build.ts';
import { openLocalToolchain, openToolchainRun } from './project-run.ts';
import { installBuildToolchain } from './project-toolchain.ts';
import { loadPublishedProject } from './published-project.ts';

// What a build needs of the machine and of the registry, settled before anything is downloaded.
export type PreparedBuild = {
  route: CompilerRouteNative;
  toolchain: LockedCompilerToolchain | UnpackedToolchain;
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
    mayBePrivate: params.context.registryReading.mayBePrivate(params.resolved.name),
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

// Builds the sources of the registry outside any project. Only a compiler named on this call can come from a folder.
export const buildPublishedPrograms = async (params: PublishedBuildParams): Promise<BellResult<ReadyProgram[]>> =>
{
  const project = await loadPublishedProject({
    context: params.context,
    resolved: params.resolved,
    commandText: params.commandText,
    mismatchFix: formatSourceFix(params),
  });

  if (!project.success)
  {
    return project;
  }

  const missingProgramError = findMissingProgramError(params, project.value);

  if (missingProgramError !== null)
  {
    return { success: false, error: missingProgramError };
  }

  const { route, toolchain } = params.prepared;
  const place = {
    context: params.context,
    commandText: params.commandText,
    folderPath: params.context.store.rootFolderPath,
    route: route,
  };
  const toolchainRun = 'folderPath' in toolchain
    ? await openLocalToolchain({ ...place, toolchain: toolchain })
    : await openToolchainRun({ ...place, key: toLockedBuild(toolchain), loadToolchain: installBuildToolchain });

  if (!toolchainRun.success)
  {
    return toolchainRun;
  }

  return runInStoreWorkFolder({
    store: params.context.store,
    jobName: 'program-build',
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
        programNames: params.names,
        workFolderPath: workFolderPath,
        sourcesText: `the source of ${formatResolvedPackage(params.resolved)} with the toolchain for ${
          compilerTargetTexts[params.prepared.toolchain.compiler.target]
        }`,
        rejectedFix: formatSourceFix(params),
        failedBuildFix: null,
      });

      return built.success ? addNamedPrograms(params, built.value.programs) : built;
    },
  });
};
