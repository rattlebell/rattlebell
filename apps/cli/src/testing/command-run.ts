import type { CommandContext } from '../command.ts';
import type { SpecBellRun } from './bell-run.ts';

import { commands } from '../commands/index.ts';
import { runSpecBell } from './bell-run.ts';

// A run of the real commands in the context.
export const runSpecBellInContext = (context: CommandContext, argv: string[]): Promise<SpecBellRun> =>
{
  return runSpecBell({
    argv: argv,
    commandEntries: commands,
    buildContext: (params) =>
    {
      return Promise.resolve({
        success: true,
        value: {
          ...context,
          report: params.report,
          askPerson: params.askPerson,
          programTerminal: params.programTerminal,
        },
      });
    },
  });
};
