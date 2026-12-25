import type { ChildProcessLineReporter, ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedTestedToolchain, Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { TestedToolchainTarget } from '@rattlebell/contract/toolchains';

import type { Command, CommandContext, ReportCommandEvent } from '../command.ts';
import type { BuildPlan, BuildPlanStep } from '../resolve/build-plan.ts';
import type { DockerMount } from '../toolchain/docker/run.ts';
import type { CompilerRoute, HostUser } from '../toolchain/host.ts';
import type { RattleTreeFolder } from '../toolchain/rattle-home.ts';

import { buildChildProcessEnv, runChildProcess } from '@rattlebell/child-process/child-process';

import { loadInstalledCrates } from '../lib/crate-manifests.ts';
import { createFolder, isExecutableFile } from '../lib/file-system.ts';
import { loadCrateLinkTargets } from '../lib/links.ts';
import { quoteShellArgument } from '../lib/shell-arguments.ts';
import { buildCompilerPath, planBuild } from '../resolve/build-plan.ts';
import { buildCompilerDockerRun } from '../toolchain/compiler/container.ts';
import { compilerStepOutcomeToError } from '../toolchain/compiler/step.ts';
import { findDockerFault, loadBindMounts, runDockerContainer } from '../toolchain/docker/client.ts';
import { findIllegalInstructionError } from '../toolchain/docker/faults.ts';
import { compilerCommands, findTestedToolchainHostFault, hostToCompilerRoute } from '../toolchain/host.ts';
import {
  buildToolchainNotInstalledError,
  findRattleTreeFolder,
  validateRattleTreeFolder,
} from '../toolchain/rattle-home.ts';
import {
  findInstalledTestedToolchain,
  formatToolchainPort,
  parseToolchainChoice,
} from '../toolchain/tested-toolchain.ts';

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

type BuildResultBuiltTested = BuildResultBuilt & {
  // What stands behind the executable, always: no proof covers it, and the platform accepts none.
  assurance: 'tested-not-proved';
  testedToolchain: LockedTestedToolchain;
};

export type BuildResult = BuildResultPrinted | BuildResultBuilt | BuildResultBuiltTested;

// Stands for the compiler in a printed command when RATTLE_HOME is not set, so the shell of the reader fills it in.
const RATTLE_HOME_PLACEHOLDER = '$RATTLE_HOME';

const COMPILER_NOT_FOUND_FIX = `Set RATTLE_HOME to ${
  compilerCommands['bell build'].checkoutAdvice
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

// Stops at the first step that fails; null when every step succeeded.
const runBuildSteps = async (params: {
  plan: BuildPlan;
  report: ReportCommandEvent;
  runStep: (
    step: BuildPlanStep,
    onLine: ChildProcessLineReporter,
  ) => Promise<BellResult<ChildProcessOutcome>>;
}): Promise<BellError | null> =>
{
  for (const step of params.plan.steps)
  {
    params.report({ kind: 'activity', label: `Compiling ${step.crateName}`, progress: null });

    const outcome = await params.runStep(step, (stream, line) =>
    {
      params.report({ kind: 'compiler-output', stream: stream, line: line });
    });

    if (!outcome.success)
    {
      return outcome.error;
    }

    const stepError = compilerStepOutcomeToError({ outcome: outcome.value, crateName: step.crateName });

    if (stepError !== null)
    {
      return stepError;
    }
  }

  return null;
};

const runNativeBuild = async (params: {
  plan: BuildPlan;
  projectFolderPath: string;
  outputFolderPath: string;
  context: CommandContext;
}): Promise<BellError | null> =>
{
  const outputFolder = await createFolder({ folderPath: params.outputFolderPath });

  if (!outputFolder.success)
  {
    return outputFolder.error;
  }

  const compilerEnv = buildChildProcessEnv(params.context.env);

  return runBuildSteps({
    plan: params.plan,
    report: params.context.report,
    runStep: async (step, onLine) =>
    {
      const outcome = await runChildProcess({
        command: step.command,
        folderPath: params.projectFolderPath,
        env: compilerEnv,
        onLine: onLine,
        timeout: null,
      });

      return { success: true, value: outcome };
    },
  });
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

  const outputFolder = await createFolder({ folderPath: params.outputFolderPath });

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

  return runBuildSteps({
    plan: params.plan,
    report: params.context.report,
    runStep: async (step, onLine) =>
    {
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
        // bell build has always named a run that Docker refused build-failed.
        runFailedCode: 'build-failed',
        platform: params.context.host.platform,
        env: dockerEnv,
        timeout: null,
        onLine: onLine,
      });

      if (!end.success)
      {
        return end;
      }

      const illegalInstructionError = findIllegalInstructionError({
        exitCodes: end.value.kind === 'exited' ? [end.value.exitCode] : [],
        commandText: 'bell build',
        programText: programText,
        platform: params.context.host.platform,
      });

      if (illegalInstructionError !== null)
      {
        return { success: false, error: illegalInstructionError };
      }

      return end;
    },
  });
};

const toPrintedResult = (plan: BuildPlan): BuildResultPrinted =>
{
  return { isPrintOnly: true, commands: plan.steps.map((step) => step.command) };
};

// The build with a tested toolchain, native on the machine of its target. It takes the toolchain of the lockfile alone.
const runTestedBuild = async (params: {
  target: TestedToolchainTarget;
  isPrintOnly: boolean;
  projectFolderPath: string;
  manifest: Manifest;
  lockfile: Lockfile;
  crateManifests: Record<PackageName, Manifest>;
  context: CommandContext;
}): Promise<BellResult<BuildResult>> =>
{
  if (!params.isPrintOnly)
  {
    const hostFault = findTestedToolchainHostFault({
      platform: params.context.host.platform,
      arch: params.context.host.arch,
      target: params.target,
    });

    if (hostFault !== null)
    {
      return { success: false, error: hostFault };
    }
  }

  const installed = await findInstalledTestedToolchain({
    context: params.context,
    target: params.target,
    pin: params.manifest.rattle,
    lockfile: params.lockfile,
  });

  if (!installed.success)
  {
    return installed;
  }

  // A folder of its own, so no program for x86-64 Linux is taken for one of the target, nor the other way round.
  const buildFolderPath = `${params.projectFolderPath}/${compilerCommands['bell build'].outputFolderPath}`;
  const outputFolderPath = `${buildFolderPath}/${params.target}`;
  const outputPath = `${outputFolderPath}/${params.manifest.name}`;
  const plan = planBuild({
    lockfile: params.lockfile,
    rootManifest: params.manifest,
    crateManifests: params.crateManifests,
    rattleHome: installed.value.folderPath,
    projectFolderPath: params.projectFolderPath,
    outputPath: outputPath,
  });

  if (!plan.success)
  {
    return plan;
  }

  if (params.isPrintOnly)
  {
    return { success: true, value: toPrintedResult(plan.value) };
  }

  if ((params.context.env['RATTLE_HOME'] ?? '') !== '')
  {
    params.context.report({
      kind: 'notice',
      text: `RATTLE_HOME is set, but a build for ${params.target} takes the tested toolchain of rattlebell.lock.`,
    });
  }

  const buildError = await runNativeBuild({
    plan: plan.value,
    projectFolderPath: params.projectFolderPath,
    outputFolderPath: outputFolderPath,
    context: params.context,
  });

  if (buildError !== null)
  {
    return { success: false, error: buildError };
  }

  return {
    success: true,
    value: {
      isPrintOnly: false,
      outputPath: outputPath,
      isRunnableOnHost: true,
      assurance: 'tested-not-proved',
      testedToolchain: installed.value.toolchain,
    },
  };
};

const formatTestedBuild = (result: BuildResultBuiltTested): string =>
{
  const port = result.testedToolchain.port;
  const lines = [
    `Built ${result.outputPath}, a program for ${result.testedToolchain.target}.`,
    'It is tested, not proved: no proof covers this executable, and it never counts as accepted by the platform.',
    `Its toolchain comes from the port ${formatToolchainPort(port)}.`,
  ];

  if (port.programLicense !== null)
  {
    lines.push(
      `The program holds code of the port under ${port.programLicense}: read that license before you give the program to others.`,
    );
  }

  return lines.join('\n');
};

export const buildCommand: Command<'build', BuildResult> = {
  run: async (input, context) =>
  {
    const choice = parseToolchainChoice(input.options.target);

    if (!choice.success)
    {
      return choice;
    }

    const installed = await loadInstalledCrates(context.cwd, 'bell build');

    if (!installed.success)
    {
      return installed;
    }

    const { project, lockfile, crateManifests } = installed.value;

    if (choice.value.kind === 'tested')
    {
      return runTestedBuild({
        target: choice.value.target,
        isPrintOnly: input.options.print,
        projectFolderPath: project.folderPath,
        manifest: project.manifest,
        lockfile: lockfile,
        crateManifests: crateManifests,
        context: context,
      });
    }

    const treeFolder = await findRattleTreeFolder({
      env: context.env,
      cwd: context.cwd,
      manifest: project.manifest,
      lockfile: lockfile,
      folders: context.toolchains,
    });
    const outputFolderPath = `${project.folderPath}/${compilerCommands['bell build'].outputFolderPath}`;
    const outputPath = `${outputFolderPath}/${project.manifest.name}`;

    const plan = planBuild({
      lockfile: lockfile,
      rootManifest: project.manifest,
      crateManifests: crateManifests,
      rattleHome: getPlannedRattleHome(treeFolder),
      projectFolderPath: project.folderPath,
      outputPath: outputPath,
    });

    if (!plan.success)
    {
      return plan;
    }

    if (input.options.print)
    {
      return { success: true, value: toPrintedResult(plan.value) };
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

    let buildError: BellError | null;

    switch (route.value.kind)
    {
      case 'native':
        buildError = await runNativeBuild({
          plan: plan.value,
          projectFolderPath: project.folderPath,
          outputFolderPath: outputFolderPath,
          context: context,
        });
        break;
      case 'container':
        buildError = await runContainerBuild({
          plan: plan.value,
          projectFolderPath: project.folderPath,
          outputFolderPath: outputFolderPath,
          compilerHome: compilerHome.value,
          user: route.value.user,
          context: context,
        });
        break;
    }

    if (buildError !== null)
    {
      return { success: false, error: buildError };
    }

    return {
      success: true,
      value: { isPrintOnly: false, outputPath: outputPath, isRunnableOnHost: route.value.kind === 'native' },
    };
  },
  text: (result) =>
  {
    if (!result.isPrintOnly && 'assurance' in result)
    {
      return formatTestedBuild(result);
    }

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
