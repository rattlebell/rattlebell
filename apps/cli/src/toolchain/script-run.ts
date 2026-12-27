import type { UnboundedProcessEnd } from '@rattlebell/child-process/foreground-process';
import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandContext } from '../command.ts';
import type { RunningScript } from '../resolve/running-scripts.ts';

import { listRegistryOptionWords } from '../lib/registry.ts';
import { quotePosixShellText } from '../lib/shell-arguments.ts';
import { formatRunningScripts, RUNNING_SCRIPTS_VARIABLE } from '../resolve/running-scripts.ts';
import { createScriptStart, runHostProcess } from './program-start.ts';

const SHELL_PATH = '/bin/sh';

// Of one argument of a process: 128 KiB, of which its closing zero byte takes one.
const LINUX_ARGUMENT_MAX_BYTES = 128 * 1024 - 1;

// Every variable of the shell, those of bell included, since a script such as one with `bell publish` needs them.
const buildScriptEnv = (
  context: Pick<CommandContext, 'env' | 'registryUrl'>,
  runningScripts: RunningScript[],
): Record<string, string> =>
{
  const env: Record<string, string> = {
    ...context.env,
    [RUNNING_SCRIPTS_VARIABLE]: formatRunningScripts(runningScripts),
  };

  // The launcher sets it for this one call of bell.
  delete env['RATTLEBELL_CALLED_AS'];

  if (listRegistryOptionWords(context).length > 0)
  {
    env['RATTLEBELL_REGISTRY'] = context.registryUrl;
  }

  return env;
};

// What follows `sh -c`: the command with each argument quoted behind it.
const buildShellArguments = (command: string, programArguments: string[]): string[] =>
{
  const commandLine = [command, ...programArguments.map(quotePosixShellText)].join(' ');

  // Linux starts nothing with a longer text, so the arguments then stand beside the command. It costs a command that
  // reads or sets `$@` itself its meaning, since the arguments are the ones of the shell there.
  return Buffer.byteLength(commandLine) > LINUX_ARGUMENT_MAX_BYTES
    ? [`${command} "$@"`, SHELL_PATH, ...programArguments]
    : [commandLine];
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
