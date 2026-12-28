import type { UnboundedProcessEnd } from '@rattlebell/child-process/foreground-process';
import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandContext } from '../command.ts';
import type { RunningScript } from '../resolve/running-scripts.ts';

import { OFFLINE_SWITCH } from '../lib/offline.ts';
import { findRegistryOption } from '../lib/registry.ts';
import { quotePosixShellText } from '../lib/shell-arguments.ts';
import { formatRunningScripts, RUNNING_SCRIPTS_VARIABLE } from '../resolve/running-scripts.ts';
import { createScriptStart, runHostProcess } from './program-start.ts';

const SHELL_PATH = '/bin/sh';

// Of one argument of a process: 128 KiB, of which its closing zero byte takes one.
const LINUX_ARGUMENT_MAX_BYTES = 128 * 1024 - 1;

// Every variable of the shell, those of bell included, since a script such as one with `bell publish` needs them.
const buildScriptEnv = (
  context: Pick<CommandContext, 'env' | 'registryUrl' | 'offline'>,
  runningScripts: RunningScript[],
): Record<string, string> =>
{
  const env: Record<string, string> = {
    ...context.env,
    [RUNNING_SCRIPTS_VARIABLE]: formatRunningScripts(runningScripts),
  };

  // The launcher sets it for this one call of bell.
  delete env['RATTLEBELL_CALLED_AS'];

  const registry = findRegistryOption(context);

  if (registry !== null)
  {
    env['RATTLEBELL_REGISTRY'] = registry;
  }

  // A bell inside the script runs as this one, also where --offline or --no-offline stood over the variable.
  if (context.offline === null)
  {
    delete env[OFFLINE_SWITCH];
  }
  else
  {
    env[OFFLINE_SWITCH] = '1';
  }

  return env;
};

// What follows `sh -c`: the command with each argument quoted behind it.
const buildShellArguments = (command: string, programArguments: string[]): string[] =>
{
  const commandLine = [command, ...programArguments.map(quotePosixShellText)].join(' ');
  // Behind a command that ends in a comment, the shell would run the second line of an argument.
  const fitsOneLine = !commandLine.includes('\n');
  const fitsLinuxArgument = Buffer.byteLength(commandLine) <= LINUX_ARGUMENT_MAX_BYTES;

  // Beside the command, the arguments are the ones of the shell, which costs a command that reads or sets `$@` itself
  // its meaning.
  return fitsOneLine && fitsLinuxArgument
    ? [commandLine]
    : [`${command} "$@"`, SHELL_PATH, ...programArguments];
};

// Runs the command of a script to its end, on this machine and in the folder of the project.
export const runScript = (params: {
  context: CommandContext;
  projectFolderPath: string;
  // The call of bell, such as "bell run dev".
  commandText: string;
  // One line, as rattlebell.json holds it.
  command: string;
  programArguments: string[];
  // This script the last one.
  runningScripts: RunningScript[];
}): Promise<BellResult<UnboundedProcessEnd>> =>
{
  return runHostProcess({
    startProgram: createScriptStart(params.context),
    command: [SHELL_PATH, '-c', ...buildShellArguments(params.command, params.programArguments)],
    folderPath: params.projectFolderPath,
    env: buildScriptEnv(params.context, params.runningScripts),
    refusedFix:
      `A script runs in ${SHELL_PATH}, which macOS and Linux have and Windows has not. Run \`${params.commandText}\` on one of them.`,
  });
};
