import type { CommandContext } from '../command.ts';
import type { RunBellParams, SpecBellRun } from './bell-run.ts';

import { commands } from '../commands/index.ts';
import { runSpecBell } from './bell-run.ts';

// A run of the real commands in the context the builder makes of what bell hands it; what the run says and asks goes
// through the terminal of the run.
export const runSpecBellWith = (
  buildContext: (params: Parameters<RunBellParams['buildContext']>[0]) => CommandContext,
  argv: string[],
): Promise<SpecBellRun> =>
{
  return runSpecBell({
    argv: argv,
    commandEntries: commands,
    buildContext: (params) =>
    {
      return Promise.resolve({
        success: true,
        value: {
          ...buildContext(params),
          report: params.report,
          askPerson: params.askPerson,
          programTerminal: params.programTerminal,
        },
      });
    },
  });
};

export const runSpecBellInContext = (context: CommandContext, argv: string[]): Promise<SpecBellRun> =>
{
  return runSpecBellWith(() => context, argv);
};
