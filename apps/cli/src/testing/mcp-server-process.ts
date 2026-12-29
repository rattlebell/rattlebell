import { runChildProcess } from '@rattlebell/child-process/child-process';
import { commandCatalogue } from '@rattlebell/contract/commands';

import { toCommandEntry } from '../command.ts';
import { readProcessEnvironment } from '../lib/process-environment.ts';
import { buildProcessContext } from '../main.ts';
import { processTerminalOutput } from '../terminal/process-terminal.ts';
import { startSpecBell } from './bell-run.ts';
import { buildSpecTool } from './mcp-tools.ts';

// Prints its pid and runs until it is stopped.
const IDLE_CHILD = 'console.log(process.pid); setInterval(() => undefined, 1000);';

// Writes to both of its streams and ends.
const NOISY_CHILD = "console.log('noise on stdout'); console.error('noise on stderr');";

const buildChildTool = (params: { name: string; script: string; breaks: boolean; }): ReturnType<typeof buildSpecTool> =>
{
  return buildSpecTool({
    name: params.name,
    takesTurn: true,
    run: async (context) =>
    {
      context.report({ kind: 'notice', text: 'A child starts.' });

      await runChildProcess({
        command: [process.execPath, '-e', params.script],
        folderPath: context.cwd,
        env: context.env,
        timeout: null,
        onLine: (_stream, line) =>
        {
          // Reaches the client as progress, so the spec learns the pid while the child runs.
          context.report({ kind: 'activity', label: line, progress: null });
          context.report({ kind: 'compiler-output', stream: 'stderr', line: line });
        },
      });

      if (params.breaks)
      {
        throw new Error('The tool broke once its child was gone.');
      }

      return { success: true, value: { name: params.name } };
    },
  });
};

const tools = [
  buildChildTool({ name: 'idle_child', script: IDLE_CHILD, breaks: false }),
  // Its stack goes to stderr, also where nobody reads that anymore.
  buildChildTool({ name: 'breaking_child', script: IDLE_CHILD, breaks: true }),
  buildChildTool({ name: 'noisy_child', script: NOISY_CHILD, breaks: false }),
];

// bell mcp as a process of its own, on the streams, the signals, and the context of a real bell, with tools that start a
// child in place of the compiler.
const mcpEntry = toCommandEntry({
  name: 'mcp',
  description: commandCatalogue.mcp,
  implementation: {
    run: async (_input, context) =>
    {
      const { serveTools } = await import('../commands/mcp/serve.ts');

      if (context.protocolHost === null)
      {
        throw new Error('The process has no streams for a protocol.');
      }

      await serveTools({
        host: context.protocolHost,
        folderPath: context.cwd,
        bellVersion: context.bellVersion,
        instructions: 'Ask the spec.',
        tools: tools,
        reportNotice: (text) =>
        {
          context.report({ kind: 'notice', text: text });
        },
      });

      return { success: true, value: null };
    },
    blocks: () => [],
  },
});

process.exitCode = await startSpecBell({
  argv: ['mcp'],
  env: readProcessEnvironment(),
  commandEntries: [mcpEntry],
  buildContext: buildProcessContext,
  output: processTerminalOutput,
});
