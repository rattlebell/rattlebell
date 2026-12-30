import type { BellCommand } from './bell-command.ts';

import { buildBellArguments } from './bell-arguments.ts';

// VS Code tells two tasks apart by their definitions, so this one holds everything in which two starts differ. A task of
// the built-in type process would get a definition without the folder, hence a type of our own.
type BellTaskDefinition = {
  type: 'rattlebell';
  arguments: string[];
  folderPath: string;
};

type BellStartReady = {
  kind: 'ready';
  definition: BellTaskDefinition;
};

type BellStartVariable = {
  kind: 'holds-variable';
};

export type BellStart = BellStartReady | BellStartVariable;

// VS Code replaces a variable such as ${command:id} in a task, and has no way to escape one.
export const holdsTaskVariable = (values: string[]): boolean =>
{
  return values.some((text) => text.includes('${'));
};

export const planBellStart = (params: {
  command: BellCommand;
  registryOrigin: string;
  folderPath: string;
}): BellStart =>
{
  const bellArguments = buildBellArguments(params.command, params.registryOrigin);

  if (holdsTaskVariable([params.folderPath, ...bellArguments]))
  {
    return { kind: 'holds-variable' };
  }

  return {
    kind: 'ready',
    definition: { type: 'rattlebell', arguments: bellArguments, folderPath: params.folderPath },
  };
};
