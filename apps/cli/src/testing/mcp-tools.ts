import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandContext, ProtocolHost } from '../command.ts';
import type { AnswerFields } from '../commands/mcp/answer.ts';
import type { Tool } from '../commands/mcp/tool.ts';

import { defineTool } from '../commands/mcp/tool.ts';
import { buildSpecCommandContextFromFetch } from './command-context.ts';

// The context of a call on this fetch, whose events reach the client. No tool of a spec draws a block.
export const buildSpecCallContext = (
  call: Parameters<ProtocolHost['openCallContext']>[0],
  fetch: typeof globalThis.fetch,
): CommandContext =>
{
  return buildSpecCommandContextFromFetch({
    cwd: call.folderPath,
    env: {},
    fetch: fetch,
    report: (event) =>
    {
      if (event.kind !== 'block-notice')
      {
        call.report(event);
      }
    },
  });
};

// A tool without an input of its own, for the server around the tools.
export const buildSpecTool = (params: {
  name: string;
  takesTurn: boolean;
  run: (context: CommandContext) => Promise<BellResult<AnswerFields>>;
}): Tool =>
{
  return defineTool({
    name: params.name,
    title: params.name,
    description: `The tool ${params.name} of a spec.`,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    input: {},
    takesTurn: params.takesTurn,
    plan: { trustedKeys: ['name'], list: null, wholeHint: 'Ask the spec.' },
    run: (_input, context) => params.run(context),
  });
};

export type HeldSpecTool = {
  tool: Tool;
  // The context of each call that started, in order.
  contexts: CommandContext[];
  // Lets the oldest call that still runs end.
  release: () => void;
};

// A tool that takes its turn and runs until the spec releases it, also after a cancel, as a clean-up does.
export const buildHeldSpecTool = (name: string): HeldSpecTool =>
{
  const contexts: CommandContext[] = [];
  const releases: (() => void)[] = [];

  return {
    tool: buildSpecTool({
      name: name,
      takesTurn: true,
      run: (context) =>
      {
        contexts.push(context);

        return new Promise((resolve) =>
        {
          releases.push(() =>
          {
            resolve({ success: true, value: { name: name } });
          });
        });
      },
    }),
    contexts: contexts,
    release: () =>
    {
      const releaseCall = releases.shift();

      if (releaseCall === undefined)
      {
        throw new Error(`No call of ${name} runs.`);
      }

      releaseCall();
    },
  };
};
