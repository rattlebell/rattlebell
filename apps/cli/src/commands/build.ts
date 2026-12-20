import type { BellError } from '@rattlebell/contract/errors';

import type { Command, CommandContext } from '../command.ts';
import type { ChildProcessOutcome } from '../lib/child-process.ts';
import type { RattleTreeFolder } from '../toolchain/rattle-home.ts';

import { mkdir } from 'node:fs/promises';

import { buildChildProcessEnv, runChildProcess } from '../lib/child-process.ts';
import { loadCrateManifests } from '../lib/crate-manifests.ts';
import { attemptFileSystemCall, isExecutableFile } from '../lib/file-system.ts';
import { loadInstalledLockfile } from '../lib/lockfile.ts';
import { loadProject } from '../lib/project.ts';
import { buildCompilerPath, planBuild } from '../resolve/build-plan.ts';
import { findHostFault } from '../toolchain/host.ts';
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

// The host check runs for a folder of the store only, so the compiler of RATTLE_HOME runs on any host as before.
const findRattleTreeError = async (params: {
  treeFolder: RattleTreeFolder;
  host: CommandContext['host'];
}): Promise<BellError | null> =>
{
  if (params.treeFolder.kind === 'rattle-home')
  {
    return findCompilerError(params.treeFolder.folderPath);
  }

  const hostFault = findHostFault({
    platform: params.host.platform,
    arch: params.host.arch,
    cpuInfoText: await params.host.loadCpuInfoText(),
    commandText: 'bell build',
  });

  if (hostFault !== null)
  {
    return hostFault;
  }

  switch (params.treeFolder.kind)
  {
    case 'in-store':
      return null;
    case 'not-pinned':
      return buildToolchainNotPinnedError('bell build');
    case 'not-locked':
    case 'not-in-store':
      return buildToolchainNotInstalledError({ rattle: params.treeFolder.rattle, commandText: 'bell build' });
  }
};

const formatChildProcessOutcome = (outcome: ChildProcessOutcome): string =>
{
  switch (outcome.kind)
  {
    case 'exited':
      return `exited with the code ${outcome.exitCode}`;
    case 'killed':
      return `was killed by the signal ${outcome.signal}`;
    case 'timed-out':
      throw new Error('A compiler step runs without a timeout, so it never times out.');
    case 'not-started':
      return `could not start: ${outcome.errorCode}`;
  }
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

    const treeError = await findRattleTreeError({ treeFolder: treeFolder, host: context.host });

    if (treeError !== null)
    {
      return { success: false, error: treeError };
    }

    const outputFolder = await attemptFileSystemCall({
      action: 'create the folder',
      path: outputFolderPath,
      call: () => mkdir(outputFolderPath, { recursive: true }),
    });

    if (!outputFolder.success)
    {
      return outputFolder;
    }

    const compilerEnv = buildChildProcessEnv(context.env);

    for (const step of plan.value.steps)
    {
      context.report({ kind: 'activity', label: `Compiling ${step.crateName}`, progress: null });

      const outcome = await runChildProcess({
        command: step.command,
        folderPath: project.value.folderPath,
        env: compilerEnv,
        onLine: (stream, line) =>
        {
          context.report({ kind: 'compiler-output', stream: stream, line: line });
        },
        timeoutMs: null,
      });

      if (outcome.kind !== 'exited' || outcome.exitCode !== 0)
      {
        return {
          success: false,
          error: {
            code: 'build-failed',
            message: `The rattle build of the crate ${step.crateName} ${formatChildProcessOutcome(outcome)}.`,
            fix:
              'Read the compiler output that bell build reported before this error, fix the cause in the source files it names, then run `bell build` again.',
          },
        };
      }
    }

    return { success: true, value: { isPrintOnly: false, outputPath: outputPath } };
  },
  text: (result) =>
  {
    if (!result.isPrintOnly)
    {
      return `Built ${result.outputPath}.`;
    }

    return result.commands.map((command) =>
    {
      return command.map(quoteShellArgument).join(' ');
    }).join('\n');
  },
};
