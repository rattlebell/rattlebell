import type { UnboundedProcessEnd } from '@rattlebell/child-process/foreground-process';
import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandContext } from '../command.ts';
import type { RunningScript } from '../resolve/running-scripts.ts';

import { listRegistryOptionWords } from '../lib/registry.ts';
import { quotePosixShellText } from '../lib/shell-arguments.ts';
import { formatRunningScripts, RUNNING_SCRIPTS_VARIABLE } from '../resolve/running-scripts.ts';
import { runHostProcess } from './program-start.ts';

const SHELL_PATH = '/bin/sh';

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
  const commandLine = [params.command, ...params.programArguments.map(quotePosixShellText)].join(' ');

  return runHostProcess({
    context: params.context,
    command: [SHELL_PATH, '-c', commandLine],
    folderPath: params.projectFolderPath,
    env: buildScriptEnv(params.context, params.runningScripts),
    refusedFix:
      `A script runs in ${SHELL_PATH}, which macOS and Linux have and Windows has not. Run \`${params.commandText}\` on one of them.`,
  });
};
