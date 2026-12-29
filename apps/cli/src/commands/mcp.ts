import { resolve } from 'node:path';

import { PRODUCTION_ORIGIN } from '@rattlebell/contract/site';

import type { Command } from '../command.ts';
import type { Tool } from './mcp/tool.ts';

import { loadExistingFolder } from './mcp/call-folder.ts';

type ServedTools = {
  serverInstructions: string;
  tools: Tool[];
};

// Its result says nothing, since the client has every answer by then and stdout belongs to the protocol.
export const buildMcpCommand = (loadTools: () => Promise<ServedTools>): Command<'mcp', null> =>
{
  return {
    run: async (input, context) =>
    {
      if (context.protocolHost === null)
      {
        return {
          success: false,
          error: {
            code: 'invalid-request',
            message: 'bell mcp speaks MCP on stdout, so it cannot print its outcome there as --json does.',
            fix: 'Run `bell mcp` without --json. Each answer of the server is JSON already.',
          },
        };
      }

      const folderPath = await loadExistingFolder(resolve(context.cwd, input.options.folder ?? '.'));

      if (!folderPath.success)
      {
        return folderPath;
      }

      if (context.programTerminal?.isInteractive === true)
      {
        context.report({
          kind: 'notice',
          text:
            `bell mcp waits for an MCP client on stdin, and a client starts it itself. ${PRODUCTION_ORIGIN}/docs/mcp says how to set one up.`,
        });
      }

      // Loaded here alone, so no other command of bell reads the SDK of the protocol at its start.
      const [{ serveTools }, { serverInstructions, tools }] = await Promise.all([
        import('./mcp/serve.ts'),
        loadTools(),
      ]);

      await serveTools({
        host: context.protocolHost,
        folderPath: folderPath.value,
        bellVersion: context.bellVersion,
        instructions: serverInstructions,
        tools: tools,
        reportNotice: (text) =>
        {
          context.report({ kind: 'notice', text: text });
        },
      });

      return { success: true, value: null };
    },
    blocks: () => [],
  };
};

export const mcpCommand = buildMcpCommand(() => import('./mcp/tools.ts'));
