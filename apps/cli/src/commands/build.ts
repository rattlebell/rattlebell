import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { Command, CommandContext } from '../command.ts';
import type { BuildPlan } from '../resolve/build-plan.ts';
import type { DockerMount } from '../toolchain/docker/run.ts';
import type { CompilerRoute, HostUser } from '../toolchain/host.ts';
import type { RattleTreeFolder } from '../toolchain/rattle-home.ts';

import { mkdir } from 'node:fs/promises';

import { buildChildProcessEnv, runChildProcess } from '@rattlebell/child-process/child-process';

import { loadCrateManifests } from '../lib/crate-manifests.ts';
import { attemptFileSystemCall, isExecutableFile } from '../lib/file-system.ts';
import { loadCrateLinkTargets } from '../lib/links.ts';
import { loadInstalledLockfile } from '../lib/lockfile.ts';
import { loadProject } from '../lib/project.ts';
import { quoteShellArgument } from '../lib/shell-arguments.ts';
import { buildCompilerPath, planBuild } from '../resolve/build-plan.ts';
import { buildCompilerDockerRun } from '../toolchain/compiler/container.ts';
import { compilerStepOutcomeToError } from '../toolchain/compiler/step.ts';
import { findDockerFault, loadBindMounts, runDockerContainer } from '../toolchain/docker/client.ts';
import { findIllegalInstructionError } from '../toolchain/docker/faults.ts';
import { hostToCompilerRoute } from '../toolchain/host.ts';
import {
  buildToolchainNotInstalledError,
  findRattleTreeFolder,
  rattleHomeCheckoutAdvice,
  validateRattleTreeFolder,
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

const COMPILER_NOT_FOUND_FIX = `Set RATTLE_HOME to ${
  rattleHomeCheckoutAdvice['bell build']
}, so that $RATTLE_HOME/build/rattle exists, then run \`bell build\` again.`;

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

const loadCompilerHome = async (params: {
  treeFolder: RattleTreeFolder;
  route: CompilerRoute;
  loadCpuInfoText: () => Promise<string | null>;
}): Promise<BellResult<string>> =>
{
  const tree = await validateRattleTreeFolder({
    treeFolder: params.treeFolder,
    route: params.route,
    commandText: 'bell build',
    loadCpuInfoText: params.loadCpuInfoText,
    buildNotInStoreError: (notInStore) =>
    {
      return buildToolchainNotInstalledError({ rattle: notInStore.rattle, commandText: 'bell build' });
    },
  });

  if (!tree.success)
  {
    return tree;
  }

  if (tree.value.kind === 'rattle-home')
  {
    const compilerError = await findCompilerError(tree.value.folderPath);

    if (compilerError !== null)
    {
      return { success: false, error: compilerError };
    }
  }

  return { success: true, value: tree.value.folderPath };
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
      timeout: null,
    });
    const stepError = compilerStepOutcomeToError({ outcome: outcome, crateName: step.crateName });

    if (stepError !== null)
    {
      return stepError;
    }
  }

  return null;
};

// Each mount reaches the container at the path the plan names, so every command of the plan holds as it is.
const loadBuildMounts = async (params: {
  compilerHome: string;
  projectFolderPath: string;
  outputFolderPath: string;
}): Promise<BellResult<DockerMount[]>> =>
{
  const linkTargets = await loadCrateLinkTargets(params.projectFolderPath);

  if (!linkTargets.success)
  {
    return linkTargets;
  }

  return loadBindMounts([
    { hostPath: params.compilerHome, containerPath: params.compilerHome, isReadOnly: true },
    { hostPath: params.projectFolderPath, containerPath: params.projectFolderPath, isReadOnly: true },
    ...linkTargets.value.map((target) =>
    {
      return { hostPath: target.realPath, containerPath: target.linkTargetPath, isReadOnly: true };
    }),
    { hostPath: params.outputFolderPath, containerPath: params.outputFolderPath, isReadOnly: false },
  ]);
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
  const dockerFault = await findDockerFault({
    commandText: 'bell build',
    folderPath: params.projectFolderPath,
    env: dockerEnv,
    timeout: null,
  });

  if (dockerFault !== null)
  {
    return dockerFault;
  }

  const outputFolder = await createOutputFolder(params.outputFolderPath);

  if (!outputFolder.success)
  {
    return outputFolder.error;
  }

  const mounts = await loadBuildMounts({
    compilerHome: params.compilerHome,
    projectFolderPath: params.projectFolderPath,
    outputFolderPath: params.outputFolderPath,
  });

  if (!mounts.success)
  {
    return mounts.error;
  }

  for (const step of params.plan.steps)
  {
    params.context.report({ kind: 'activity', label: `Compiling ${step.crateName}`, progress: null });

    const programText = `the compiler of the crate ${step.crateName}`;
    const end = await runDockerContainer({
      run: buildCompilerDockerRun({
        command: step.command,
        folderPath: params.projectFolderPath,
        mounts: mounts.value,
        user: params.user,
      }),
      commandText: 'bell build',
      programText: programText,
      platform: params.context.host.platform,
      env: dockerEnv,
      timeout: null,
      onLine: (stream, line) =>
      {
        params.context.report({ kind: 'compiler-output', stream: stream, line: line });
      },
    });

    if (!end.success)
    {
      return end.error;
    }

    const illegalInstructionError = findIllegalInstructionError({
      exitCodes: end.value.kind === 'exited' ? [end.value.exitCode] : [],
      commandText: 'bell build',
      programText: programText,
      platform: params.context.host.platform,
    });

    if (illegalInstructionError !== null)
    {
      return illegalInstructionError;
    }

    const stepError = compilerStepOutcomeToError({ outcome: end.value, crateName: step.crateName });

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
      cwd: context.cwd,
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
      commandText: 'bell build',
    });

    if (!route.success)
    {
      return route;
    }

    const compilerHome = await loadCompilerHome({
      treeFolder: treeFolder,
      route: route.value,
      loadCpuInfoText: context.host.loadCpuInfoText,
    });

    if (!compilerHome.success)
    {
      return compilerHome;
    }

    switch (route.value.kind)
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
          user: route.value.user,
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
