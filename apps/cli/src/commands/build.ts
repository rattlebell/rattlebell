import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { Command, CommandContext } from '../command.ts';
import type { BuildPlan } from '../resolve/build-plan.ts';
import type { ContainerMount } from '../toolchain/container.ts';
import type { CompilerRouteContainer, CompilerRouteNative, HostUser } from '../toolchain/host.ts';
import type { RattleTreeFolder } from '../toolchain/rattle-home.ts';

import { mkdir, realpath } from 'node:fs/promises';

import { buildChildProcessEnv, runChildProcess } from '../lib/child-process.ts';
import { loadCrateManifests } from '../lib/crate-manifests.ts';
import { attemptFileSystemCall, isExecutableFile } from '../lib/file-system.ts';
import { loadCrateLinkTargets } from '../lib/links.ts';
import { loadInstalledLockfile } from '../lib/lockfile.ts';
import { loadProject } from '../lib/project.ts';
import { buildCompilerPath, planBuild } from '../resolve/build-plan.ts';
import { compilerStepOutcomeToError } from '../toolchain/compiler-step.ts';
import {
  containerOutcomeToError,
  dockerProbeCommand,
  dockerProbeOutcomeToError,
  EXEC_FORMAT_ERROR_TEXT,
  planContainerRun,
} from '../toolchain/container.ts';
import { findAvx2Fault, hostToCompilerRoute } from '../toolchain/host.ts';
import {
  buildToolchainNotInstalledError,
  buildToolchainNotPinnedError,
  findRattleTreeFolder,
} from '../toolchain/rattle-home.ts';

type BuildResultPrinted = {
  isPrintOnly: true;
  commands: string[][];
};

type BuildResultBuilt = {
  isPrintOnly: false;
  outputPath: string;
  // False when the program was built in a container for x86-64 Linux on a machine that does not run it.
  isRunnableOnHost: boolean;
};

export type BuildResult = BuildResultPrinted | BuildResultBuilt;

// Relative to the folder of the project.
const BUILD_OUTPUT_FOLDER_PATH = '.rattlebell/build';
// Stands for the compiler in a printed command when RATTLE_HOME is not set, so the shell of the reader fills it in.
const RATTLE_HOME_PLACEHOLDER = '$RATTLE_HOME';

const SHELL_SAFE_ARGUMENT_EXPRESSION = /^[\w@%+=:,./-]+$/u;

const quoteShellArgument = (argument: string): string =>
{
  if (SHELL_SAFE_ARGUMENT_EXPRESSION.test(argument))
  {
    return argument;
  }

  return `'${argument.replaceAll("'", `'\\''`)}'`;
};

const COMPILER_NOT_FOUND_FIX =
  'Set RATTLE_HOME to the folder rattle of a checkout of the Rattle repository in which the compiler was built, so that $RATTLE_HOME/build/rattle exists, then run `bell build` again.';

const findCompilerError = async (rattleHome: string): Promise<BellError | null> =>
{
  const compilerPath = buildCompilerPath(rattleHome);

  if (await isExecutableFile(compilerPath))
  {
    return null;
  }

  return {
    code: 'compiler-not-found',
    message: `RATTLE_HOME is ${rattleHome}, but ${compilerPath} is no executable file.`,
    fix: COMPILER_NOT_FOUND_FIX,
  };
};

// The folder of the tree a plan names; the placeholder for a tree no folder holds.
const getPlannedRattleHome = (treeFolder: RattleTreeFolder): string =>
{
  switch (treeFolder.kind)
  {
    case 'rattle-home':
    case 'in-store':
      return treeFolder.folderPath;
    case 'not-pinned':
    case 'not-locked':
    case 'not-in-store':
      return RATTLE_HOME_PLACEHOLDER;
  }
};

// The CPU counts only where the store toolchain runs natively: a container emulates its own, and a compiler of
// RATTLE_HOME runs unchecked on x86-64 Linux, as it always did.
const loadCompilerHome = async (params: {
  treeFolder: RattleTreeFolder;
  route: CompilerRouteNative | CompilerRouteContainer;
  host: CommandContext['host'];
}): Promise<BellResult<string>> =>
{
  if (params.treeFolder.kind === 'rattle-home')
  {
    const compilerError = await findCompilerError(params.treeFolder.folderPath);

    if (compilerError !== null)
    {
      return { success: false, error: compilerError };
    }

    return { success: true, value: params.treeFolder.folderPath };
  }

  if (params.route.kind === 'native')
  {
    const avx2Fault = findAvx2Fault(await params.host.loadCpuInfoText(), 'bell build');

    if (avx2Fault !== null)
    {
      return { success: false, error: avx2Fault };
    }
  }

  switch (params.treeFolder.kind)
  {
    case 'in-store':
      return { success: true, value: params.treeFolder.folderPath };
    case 'not-pinned':
      return { success: false, error: buildToolchainNotPinnedError('bell build') };
    case 'not-locked':
    case 'not-in-store':
      return {
        success: false,
        error: buildToolchainNotInstalledError({ rattle: params.treeFolder.rattle, commandText: 'bell build' }),
      };
  }
};

const createOutputFolder = (outputFolderPath: string): Promise<BellResult<string | undefined>> =>
{
  return attemptFileSystemCall({
    action: 'create the folder',
    path: outputFolderPath,
    call: () => mkdir(outputFolderPath, { recursive: true }),
  });
};

const runNativeBuild = async (params: {
  plan: BuildPlan;
  projectFolderPath: string;
  outputFolderPath: string;
  context: CommandContext;
}): Promise<BellError | null> =>
{
  const outputFolder = await createOutputFolder(params.outputFolderPath);

  if (!outputFolder.success)
  {
    return outputFolder.error;
  }

  const compilerEnv = buildChildProcessEnv(params.context.env);

  for (const step of params.plan.steps)
  {
    params.context.report({ kind: 'activity', label: `Compiling ${step.crateName}`, progress: null });

    const outcome = await runChildProcess({
      command: step.command,
      folderPath: params.projectFolderPath,
      env: compilerEnv,
      onLine: (stream, line) =>
      {
        params.context.report({ kind: 'compiler-output', stream: stream, line: line });
      },
      timeoutMs: null,
    });
    const stepError = compilerStepOutcomeToError({ outcome: outcome, crateName: step.crateName });

    if (stepError !== null)
    {
      return stepError;
    }
  }

  return null;
};

const loadRealPath = (path: string): Promise<BellResult<string>> =>
{
  return attemptFileSystemCall({ action: 'resolve the path', path: path, call: () => realpath(path) });
};

// Each mount reaches the container at the path the plan names, so every command of the plan holds as it is.
const loadReadMounts = async (params: {
  compilerHome: string;
  projectFolderPath: string;
}): Promise<BellResult<ContainerMount[]>> =>
{
  const mounts: ContainerMount[] = [];

  for (const path of [params.compilerHome, params.projectFolderPath])
  {
    const hostPath = await loadRealPath(path);

    if (!hostPath.success)
    {
      return hostPath;
    }

    mounts.push({ hostPath: hostPath.value, containerPath: path });
  }

  const linkTargets = await loadCrateLinkTargets(params.projectFolderPath);

  if (!linkTargets.success)
  {
    return linkTargets;
  }

  for (const target of linkTargets.value)
  {
    mounts.push({ hostPath: target.realPath, containerPath: target.linkTargetPath });
  }

  return { success: true, value: mounts };
};

const runContainerBuild = async (params: {
  plan: BuildPlan;
  projectFolderPath: string;
  outputFolderPath: string;
  compilerHome: string;
  user: HostUser;
  context: CommandContext;
}): Promise<BellError | null> =>
{
  const dockerEnv = buildChildProcessEnv(params.context.env);
  const probeOutcome = await runChildProcess({
    command: dockerProbeCommand,
    folderPath: params.projectFolderPath,
    env: dockerEnv,
    onLine: () =>
    {
      // The probe answers only through its exit code.
    },
    timeoutMs: null,
  });
  const probeError = dockerProbeOutcomeToError(probeOutcome);

  if (probeError !== null)
  {
    return probeError;
  }

  const outputFolder = await createOutputFolder(params.outputFolderPath);

  if (!outputFolder.success)
  {
    return outputFolder.error;
  }

  const outputHostPath = await loadRealPath(params.outputFolderPath);

  if (!outputHostPath.success)
  {
    return outputHostPath.error;
  }

  const readMounts = await loadReadMounts({
    compilerHome: params.compilerHome,
    projectFolderPath: params.projectFolderPath,
  });

  if (!readMounts.success)
  {
    return readMounts.error;
  }

  for (const step of params.plan.steps)
  {
    params.context.report({ kind: 'activity', label: `Compiling ${step.crateName}`, progress: null });

    const containerCommand = planContainerRun({
      command: step.command,
      folderPath: params.projectFolderPath,
      readMounts: readMounts.value,
      outputMount: { hostPath: outputHostPath.value, containerPath: params.outputFolderPath },
      user: params.user,
    });

    if (!containerCommand.success)
    {
      return containerCommand.error;
    }

    let hasExecFormatError = false;
    const outcome = await runChildProcess({
      command: containerCommand.value,
      folderPath: params.projectFolderPath,
      env: dockerEnv,
      onLine: (stream, line) =>
      {
        if (stream === 'stderr' && line.endsWith(EXEC_FORMAT_ERROR_TEXT))
        {
          hasExecFormatError = true;
        }

        params.context.report({ kind: 'compiler-output', stream: stream, line: line });
      },
      timeoutMs: null,
    });
    const stepError = containerOutcomeToError({
      outcome: outcome,
      crateName: step.crateName,
      platform: params.context.host.platform,
      hasExecFormatError: hasExecFormatError,
    });

    if (stepError !== null)
    {
      return stepError;
    }
  }

  return null;
};

export const buildCommand: Command<'build', BuildResult> = {
  run: async (input, context) =>
  {
    const project = await loadProject(context.cwd);

    if (!project.success)
    {
      return project;
    }

    const lockfile = await loadInstalledLockfile(project.value.folderPath, 'bell build');

    if (!lockfile.success)
    {
      return lockfile;
    }

    const crateManifests = await loadCrateManifests({
      projectFolderPath: project.value.folderPath,
      lockfile: lockfile.value,
      commandText: 'bell build',
    });

    if (!crateManifests.success)
    {
      return crateManifests;
    }

    const treeFolder = await findRattleTreeFolder({
      env: context.env,
      manifest: project.value.manifest,
      lockfile: lockfile.value,
      folders: context.toolchains,
    });
    const outputFolderPath = `${project.value.folderPath}/${BUILD_OUTPUT_FOLDER_PATH}`;
    const outputPath = `${outputFolderPath}/${project.value.manifest.name}`;

    const plan = planBuild({
      lockfile: lockfile.value,
      rootManifest: project.value.manifest,
      crateManifests: crateManifests.value,
      rattleHome: getPlannedRattleHome(treeFolder),
      projectFolderPath: project.value.folderPath,
      outputPath: outputPath,
    });

    if (!plan.success)
    {
      return plan;
    }

    if (input.options.print)
    {
      return {
        success: true,
        value: {
          isPrintOnly: true,
          commands: plan.value.steps.map((step) =>
          {
            return step.command;
          }),
        },
      };
    }

    const route = hostToCompilerRoute({
      platform: context.host.platform,
      arch: context.host.arch,
      user: context.host.user,
    });

    if (route.kind === 'unsupported')
    {
      return { success: false, error: route.error };
    }

    const compilerHome = await loadCompilerHome({ treeFolder: treeFolder, route: route, host: context.host });

    if (!compilerHome.success)
    {
      return compilerHome;
    }

    switch (route.kind)
    {
      case 'native':
      {
        const buildError = await runNativeBuild({
          plan: plan.value,
          projectFolderPath: project.value.folderPath,
          outputFolderPath: outputFolderPath,
          context: context,
        });

        if (buildError !== null)
        {
          return { success: false, error: buildError };
        }

        return { success: true, value: { isPrintOnly: false, outputPath: outputPath, isRunnableOnHost: true } };
      }
      case 'container':
      {
        const buildError = await runContainerBuild({
          plan: plan.value,
          projectFolderPath: project.value.folderPath,
          outputFolderPath: outputFolderPath,
          compilerHome: compilerHome.value,
          user: route.user,
          context: context,
        });

        if (buildError !== null)
        {
          return { success: false, error: buildError };
        }

        return { success: true, value: { isPrintOnly: false, outputPath: outputPath, isRunnableOnHost: false } };
      }
    }
  },
  text: (result) =>
  {
    if (!result.isPrintOnly && result.isRunnableOnHost)
    {
      return `Built ${result.outputPath}.`;
    }

    if (!result.isPrintOnly)
    {
      return `Built ${result.outputPath}, a program for x86-64 Linux, which this machine does not run.`;
    }

    return result.commands.map((command) =>
    {
      return command.map(quoteShellArgument).join(' ');
    }).join('\n');
  },
};
