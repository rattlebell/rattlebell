import type { Readable } from 'node:stream';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import type { Command, ReportCommandEvent } from '../command.ts';
import type { InstalledToolchainHome } from '../toolchain/rattle-home.ts';

import { spawn } from 'node:child_process';
import { access, constants, mkdir, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';

import { attemptFileSystemCall } from '../lib/file-system.ts';
import { loadInstalledLockfile } from '../lib/lockfile.ts';
import { loadManifest, loadProject } from '../lib/project.ts';
import { buildCompilerPath, CRATE_LINKS_FOLDER_PATH, getSortedPackageNames, planBuild } from '../resolve/build-plan.ts';
import { findHostFault } from '../toolchain/host.ts';
import { findInstalledToolchainHome } from '../toolchain/rattle-home.ts';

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

type CompilerStepOutcomeExited = {
  kind: 'exited';
  exitCode: number;
};

type CompilerStepOutcomeKilled = {
  kind: 'killed';
  signal: string;
};

type CompilerStepOutcomeNotStarted = {
  kind: 'not-started';
  errorCode: string;
};

type CompilerStepOutcome = CompilerStepOutcomeExited | CompilerStepOutcomeKilled | CompilerStepOutcomeNotStarted;

// The compiler is downloaded code, so no variable of bell, such as RATTLEBELL_TOKEN, reaches it.
export const buildCompilerEnv = (env: Record<string, string>): Record<string, string> =>
{
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('RATTLEBELL_')));
};

// Settles once the process and both line readers closed, so no line is reported after the outcome.
const runCompilerStep = (params: {
  command: string[];
  folderPath: string;
  env: Record<string, string>;
  report: ReportCommandEvent;
}): Promise<CompilerStepOutcome> =>
{
  const [executablePath, ...compilerArguments] = params.command;

  if (executablePath === undefined)
  {
    throw new Error('A compiler step holds no command.');
  }

  return new Promise((resolve) =>
  {
    const child = spawn(executablePath, compilerArguments, {
      cwd: params.folderPath,
      env: params.env,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let outcome: CompilerStepOutcome | null = null;
    let openReaderCount = 2;

    const settleWhenClosed = (): void =>
    {
      if (outcome !== null && openReaderCount === 0)
      {
        resolve(outcome);
      }
    };

    const reportStreamLines = (stream: Readable, streamName: 'stdout' | 'stderr'): void =>
    {
      const reader = createInterface({ input: stream, crlfDelay: Infinity });

      reader.on('line', (line) =>
      {
        params.report({ kind: 'compiler-output', stream: streamName, line: line });
      });

      reader.on('close', () =>
      {
        openReaderCount -= 1;
        settleWhenClosed();
      });
    };

    reportStreamLines(child.stdout, 'stdout');
    reportStreamLines(child.stderr, 'stderr');

    child.on('error', (error: NodeJS.ErrnoException) =>
    {
      outcome ??= { kind: 'not-started', errorCode: error.code ?? error.message };
      settleWhenClosed();
    });

    child.on('close', (exitCode, signal) =>
    {
      if (exitCode !== null)
      {
        outcome ??= { kind: 'exited', exitCode: exitCode };
      }
      else if (signal !== null)
      {
        outcome ??= { kind: 'killed', signal: signal };
      }
      else
      {
        throw new Error('The compiler closed with neither an exit code nor a signal.');
      }

      settleWhenClosed();
    });
  });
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

const formatCompilerStepOutcome = (outcome: CompilerStepOutcome): string =>
{
  switch (outcome.kind)
  {
    case 'exited':
      return `exited with the code ${outcome.exitCode}`;
    case 'killed':
      return `was killed by the signal ${outcome.signal}`;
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

    const compilerError = installedHome === null
      ? await findCompilerError(rattleHome)
      : findHostFault({
        platform: context.host.platform,
        arch: context.host.arch,
        cpuInfoText: await context.host.loadCpuInfoText(),
      }) ?? findInstalledToolchainError(installedHome);

    if (compilerError !== null)
    {
      return { success: false, error: compilerError };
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

    const compilerEnv = buildCompilerEnv(context.env);

    for (const step of plan.value.steps)
    {
      context.report({ kind: 'activity', label: `Compiling ${step.crateName}`, progress: null });

      const outcome = await runCompilerStep({
        command: step.command,
        folderPath: project.value.folderPath,
        env: compilerEnv,
        report: context.report,
      });

      if (outcome.kind !== 'exited' || outcome.exitCode !== 0)
      {
        return {
          success: false,
          error: {
            code: 'build-failed',
            message: `The rattle build of the crate ${step.crateName} ${formatCompilerStepOutcome(outcome)}.`,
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
