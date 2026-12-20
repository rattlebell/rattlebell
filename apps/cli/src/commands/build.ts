import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import type { Command, CommandContext } from '../command.ts';
import type { BuildPlan } from '../resolve/build-plan.ts';
import type { ContainerMount } from '../toolchain/container.ts';
import type { CompilerRouteContainer, CompilerRouteNative, HostUser } from '../toolchain/host.ts';
import type { InstalledToolchainHome } from '../toolchain/rattle-home.ts';

import { access, constants, mkdir, realpath, stat } from 'node:fs/promises';

import { attemptFileSystemCall } from '../lib/file-system.ts';
import { loadCrateLinkTargets } from '../lib/links.ts';
import { loadInstalledLockfile } from '../lib/lockfile.ts';
import { loadManifest, loadProject } from '../lib/project.ts';
import { buildCompilerPath, CRATE_LINKS_FOLDER_PATH, getSortedPackageNames, planBuild } from '../resolve/build-plan.ts';
import { buildCompilerEnv, compilerStepOutcomeToError, runProcessStep } from '../toolchain/compiler-step.ts';
import {
  containerOutcomeToError,
  dockerProbeCommand,
  dockerProbeOutcomeToError,
  EXEC_FORMAT_ERROR_TEXT,
  planContainerRun,
} from '../toolchain/container.ts';
import { findAvx2Fault, hostToCompilerRoute } from '../toolchain/host.ts';
import { findInstalledToolchainHome } from '../toolchain/rattle-home.ts';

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

const loadCrateManifests = async (params: {
  projectFolderPath: string;
  lockfile: Lockfile;
}): Promise<BellResult<Record<PackageName, Manifest>>> =>
{
  const crateManifests: Record<PackageName, Manifest> = {};

  for (const name of getSortedPackageNames(params.lockfile.packages))
  {
    const linkFolderPath = `${params.projectFolderPath}/${CRATE_LINKS_FOLDER_PATH}/${name}`;
    const manifest = await loadManifest(linkFolderPath);

    if (!manifest.success && manifest.error.code === 'manifest-not-found')
    {
      return {
        success: false,
        error: {
          code: 'not-installed',
          message: `The crate ${name} is not installed: its link ${linkFolderPath} holds no rattlebell.json.`,
          fix: `Run \`bell install\` in ${params.projectFolderPath}, then run \`bell build\` again.`,
        },
      };
    }

    if (!manifest.success)
    {
      return manifest;
    }

    crateManifests[name] = manifest.value;
  }

  return { success: true, value: crateManifests };
};

const isExecutableFile = async (path: string): Promise<boolean> =>
{
  try
  {
    const stats = await stat(path);

    if (!stats.isFile())
    {
      return false;
    }

    await access(path, constants.X_OK);

    return true;
  }
  catch
  {
    return false;
  }
};

const COMPILER_NOT_FOUND_FIX =
  'Set RATTLE_HOME to the folder rattle of a checkout of the Rattle repository in which the compiler was built, so that $RATTLE_HOME/build/rattle exists, then run `bell build` again.';

const findCompilerError = async (rattleHome: string | null): Promise<BellError | null> =>
{
  if (rattleHome === null)
  {
    const placeholderCompilerPath = buildCompilerPath(RATTLE_HOME_PLACEHOLDER);

    return {
      code: 'compiler-not-found',
      message: `RATTLE_HOME is not set, so bell build finds no compiler at ${placeholderCompilerPath}.`,
      fix: COMPILER_NOT_FOUND_FIX,
    };
  }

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

const findInstalledToolchainError = (installedHome: InstalledToolchainHome): BellError | null =>
{
  switch (installedHome.kind)
  {
    case 'store':
      return null;
    case 'not-pinned':
      return {
        code: 'toolchain-not-pinned',
        message: 'RATTLE_HOME is not set, and rattlebell.json pins no Rattle toolchain.',
        fix:
          'Run `bell toolchain install`, which installs the newest verified toolchain and pins it, or set RATTLE_HOME to the folder rattle of a checkout of the Rattle repository in which the compiler was built.',
      };
    case 'not-installed':
      return {
        code: 'toolchain-not-installed',
        message:
          `rattlebell.json pins the Rattle toolchain ${installedHome.rattle}, which rattlebell.lock does not lock or the store does not hold under the locked integrity.`,
        fix: 'Run `bell toolchain install`, then run `bell build` again.',
      };
  }
};

// The CPU counts only where the store toolchain runs natively: a container emulates its own, and a compiler of
// RATTLE_HOME runs unchecked on x86-64 Linux, as it always did.
const findStoreToolchainError = async (params: {
  installedHome: InstalledToolchainHome;
  route: CompilerRouteNative | CompilerRouteContainer;
  host: CommandContext['host'];
}): Promise<BellError | null> =>
{
  if (params.route.kind === 'native')
  {
    const avx2Fault = findAvx2Fault(await params.host.loadCpuInfoText());

    if (avx2Fault !== null)
    {
      return avx2Fault;
    }
  }

  return findInstalledToolchainError(params.installedHome);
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

  const compilerEnv = buildCompilerEnv(params.context.env);

  for (const step of params.plan.steps)
  {
    params.context.report({ kind: 'activity', label: `Compiling ${step.crateName}`, progress: null });

    const outcome = await runProcessStep({
      command: step.command,
      folderPath: params.projectFolderPath,
      env: compilerEnv,
      reportLine: (stream, line) =>
      {
        params.context.report({ kind: 'compiler-output', stream: stream, line: line });
      },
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
  const dockerEnv = buildCompilerEnv(params.context.env);
  const probeOutcome = await runProcessStep({
    command: dockerProbeCommand,
    folderPath: params.projectFolderPath,
    env: dockerEnv,
    reportLine: () =>
    {
      // The probe answers only through its exit code.
    },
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
    const outcome = await runProcessStep({
      command: containerCommand.value,
      folderPath: params.projectFolderPath,
      env: dockerEnv,
      reportLine: (stream, line) =>
      {
        if (stream === 'stderr' && line.endsWith(EXEC_FORMAT_ERROR_TEXT))
        {
          hasExecFormatError = true;
        }

        params.context.report({ kind: 'compiler-output', stream: stream, line: line });
      },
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
    });

    if (!crateManifests.success)
    {
      return crateManifests;
    }

    const rattleHomeValue = context.env['RATTLE_HOME'];
    const rattleHome = rattleHomeValue === undefined || rattleHomeValue === '' ? null : rattleHomeValue;
    const installedHome = rattleHome === null
      ? await findInstalledToolchainHome({
        manifest: project.value.manifest,
        lockfile: lockfile.value,
        toolchains: context.toolchains,
      })
      : null;
    const installedRattleHome = installedHome !== null && installedHome.kind === 'store'
      ? installedHome.rattleHome
      : null;
    const outputFolderPath = `${project.value.folderPath}/${BUILD_OUTPUT_FOLDER_PATH}`;
    const outputPath = `${outputFolderPath}/${project.value.manifest.name}`;

    const plan = planBuild({
      lockfile: lockfile.value,
      rootManifest: project.value.manifest,
      crateManifests: crateManifests.value,
      rattleHome: rattleHome ?? installedRattleHome ?? RATTLE_HOME_PLACEHOLDER,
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

    const compilerError = installedHome === null
      ? await findCompilerError(rattleHome)
      : await findStoreToolchainError({ installedHome: installedHome, route: route, host: context.host });

    if (compilerError !== null)
    {
      return { success: false, error: compilerError };
    }

    const compilerHome = rattleHome ?? installedRattleHome;

    if (compilerHome === null)
    {
      throw new Error('A compiler passed its checks without a home.');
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
          compilerHome: compilerHome,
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
