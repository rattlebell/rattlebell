import type { UnboundedProcessEnd } from '@rattlebell/child-process/foreground-process';
import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandContext } from '../command.ts';
import type { RunningScript } from '../resolve/running-scripts.ts';

import { OFFLINE_SWITCH } from '../lib/offline.ts';
import { findRegistryOption } from '../lib/registry.ts';
import { formatRunningScripts, RUNNING_SCRIPTS_VARIABLE } from '../resolve/running-scripts.ts';
import { createScriptStart, runHostProcess } from './program-start.ts';
import { buildShellStart, findScriptShell } from './script-shell.ts';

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

// Runs the command of a script to its end, on this machine and in the folder of the project.
export const runScript = async (params: {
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
  const shell = await findScriptShell({
    platform: params.context.host.platform,
    pathVariable: params.context.env['PATH'] ?? '',
    commandText: params.commandText,
  });

  if (!shell.success)
  {
    return shell;
  }

  const shellStart = buildShellStart({
    shell: shell.value,
    command: params.command,
    programArguments: params.programArguments,
    env: buildScriptEnv(params.context, params.runningScripts),
  });

  if (!shellStart.success)
  {
    return shellStart;
  }

  return runHostProcess({
    startProgram: createScriptStart(params.context),
    command: shellStart.value.command,
    folderPath: params.projectFolderPath,
    env: shellStart.value.env,
    refusedFix:
      `A script runs in ${shell.value.path}, in the folder ${params.projectFolderPath}. Make sure that both are there and that you may use them, then run \`${params.commandText}\` again.`,
  });
};
