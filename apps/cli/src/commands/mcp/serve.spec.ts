import type { CallToolResult, ClientOptions } from '@modelcontextprotocol/client';

import { PassThrough, Writable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { CommandContext } from '../../command.ts';
import type { SpecMcpClient } from '../../testing/mcp-client.ts';
import type { Tool } from './tool.ts';

import { buildSpecCommandContextFromFetch, SPEC_BELL_VERSION } from '../../testing/command-context.ts';
import { connectSpecMcpClient, getSpecAnswerText } from '../../testing/mcp-client.ts';
import { buildHeldSpecTool, buildSpecTool } from '../../testing/mcp-tools.ts';
import { serveTools } from './serve.ts';
import { defineTool } from './tool.ts';

const greetTool = defineTool({
  name: 'greet',
  title: 'Greet',
  description: 'Greets somebody.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  input: { name: z.string() },
  takesTurn: false,
  plan: { trustedKeys: ['greeting'], list: null, wholeHint: 'Ask the spec.' },
  run: (input) => Promise.resolve({ success: true, value: { greeting: `Hello, ${input.name}.` } }),
});

const chattyTool = buildSpecTool({
  name: 'chatty',
  takesTurn: false,
  run: (context) =>
  {
    context.report({ kind: 'activity', label: 'Reading', progress: null });
    context.report({ kind: 'activity', label: 'Proving', progress: { done: 1, total: 4 } });

    return Promise.resolve({ success: true, value: { name: 'chatty' } });
  },
});

const brokenTool = buildSpecTool({
  name: 'broken',
  takesTurn: true,
  run: () => Promise.reject(new Error('A secret of the stack.')),
});

type SpecServer = SpecMcpClient & {
  input: PassThrough;
  // Breaks stdout: from here on each write fails, as for a client that closed the pipe.
  breakOutput: () => void;
  stop: () => void;
  notices: string[];
  // Whether the server settled.
  hasEnded: () => boolean;
  ended: Promise<void>;
};

const startSpecServer = async (tools: Tool[], clientOptions?: ClientOptions): Promise<SpecServer> =>
{
  const input = new PassThrough();
  const clientOutput = new PassThrough();
  const stopController = new AbortController();
  const notices: string[] = [];
  let broken = false;
  let hasEnded = false;

  const output = new Writable({
    write: (chunk, _encoding, callback) =>
    {
      if (broken)
      {
        callback(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));

        return;
      }

      clientOutput.write(chunk);
      callback();
    },
  });
  const ended = serveTools({
    host: {
      openConnection: () => ({ input: input, output: output, stopSignal: stopController.signal }),
      openCallContext: (call) =>
      {
        return buildSpecCommandContextFromFetch({
          cwd: call.folderPath,
          env: {},
          // Answers whether the signal of the call lets a request go out.
          fetch: () =>
          {
            return call.signal.aborted
              ? Promise.reject(new Error('The signal of the call aborted.'))
              : Promise.resolve(new Response());
          },
          report: (event) =>
          {
            if (event.kind !== 'block-notice')
            {
              call.report(event);
            }
          },
        });
      },
    },
    folderPath: '/project',
    bellVersion: SPEC_BELL_VERSION,
    instructions: 'Ask the spec.',
    tools: tools,
    reportNotice: (text) => notices.push(text),
  }).then(() =>
  {
    hasEnded = true;
  });
  const connected = await connectSpecMcpClient({ input: input, output: clientOutput }, clientOptions);

  return {
    ...connected,
    input: input,
    breakOutput: () =>
    {
      broken = true;
    },
    stop: () =>
    {
      stopController.abort();
    },
    notices: notices,
    hasEnded: () => hasEnded,
    ended: ended,
  };
};

const listProgressLines = (server: SpecServer): string[] =>
{
  return server.lines.filter((line) => line.includes('notifications/progress'));
};

// Long enough for each message on its way to arrive.
const settleMessages = async (server: SpecServer): Promise<void> =>
{
  await server.client.listTools();
};

const waitForAbort = async (context: CommandContext | undefined): Promise<void> =>
{
  await vi.waitFor(async () =>
  {
    await expect(context?.fetch('https://r.test')).rejects.toThrow();
  });
};

describe('serveTools', () =>
{
  it('lists each tool with its closed input and its annotations, and names bell with its version', async () =>
  {
    const server = await startSpecServer([greetTool]);

    const { tools } = await server.client.listTools();

    expect(tools).toEqual([
      expect.objectContaining({
        name: 'greet',
        title: 'Greet',
        description: 'Greets somebody.',
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      }),
    ]);
    expect(tools[0]?.inputSchema).toMatchObject({ required: ['name'], additionalProperties: false });
    expect(Object.keys(tools[0]?.inputSchema.properties ?? {})).toEqual(['name', 'folder']);
    expect(server.client.getServerVersion()).toMatchObject({ name: 'bell', version: SPEC_BELL_VERSION });
    expect(server.client.getInstructions()).toBe('Ask the spec.');
  });

  it.each(['legacy', 'auto'] as const)(
    'answers a call as an object and as the same JSON in one text, to a client that opens its session as %s',
    async (mode) =>
    {
      const server = await startSpecServer([greetTool], { versionNegotiation: { mode: mode } });

      const result = await server.client.callTool({ name: 'greet', arguments: { name: 'ada' } });

      expect(result.structuredContent).toEqual({ result: { greeting: 'Hello, ada.' }, leftOut: [] });
      expect(JSON.parse(getSpecAnswerText(result))).toEqual(result.structuredContent);
      expect(result.isError).toBe(false);
    },
  );

  it('answers a call of an unknown tool with the error of the protocol', async () =>
  {
    const server = await startSpecServer([greetTool]);

    await expect(server.client.callTool({ name: 'publish' })).rejects.toMatchObject({ code: -32602 });
  });

  it.each([
    { title: 'a wrong argument', arguments: { name: 7 }, named: 'name' },
    { title: 'a key the tool does not name', arguments: { name: 'ada', unsafe: true }, named: 'unsafe' },
  ])('refuses $title before anything runs', async (testCase) =>
  {
    const run = vi.fn(greetTool.run);
    const server = await startSpecServer([{ ...greetTool, run: run }]);

    const result = await server.client.callTool({ name: 'greet', arguments: testCase.arguments });

    expect(result.isError).toBe(true);
    expect(getSpecAnswerText(result)).toContain(testCase.named);
    expect(run).not.toHaveBeenCalled();
  });

  it('runs one call that takes a turn after the other, and one that takes none beside them', async () =>
  {
    const held = buildHeldSpecTool('held');
    const server = await startSpecServer([held.tool, greetTool]);
    const first = server.client.callTool({ name: 'held' });
    const second = server.client.callTool({ name: 'held' });

    await server.client.callTool({ name: 'greet', arguments: { name: 'ada' } });

    expect(held.contexts).toHaveLength(1);

    held.release();
    await first;
    await vi.waitFor(() =>
    {
      expect(held.contexts).toHaveLength(2);
    });
    held.release();

    expect((await second).structuredContent).toEqual({ result: { name: 'held' }, leftOut: [] });
  });

  it('never runs a call that was cancelled in the queue, and runs the one behind it', async () =>
  {
    const held = buildHeldSpecTool('held');
    const skipped = buildHeldSpecTool('skipped');
    const server = await startSpecServer([held.tool, skipped.tool]);
    const canceller = new AbortController();
    const first = server.client.callTool({ name: 'held' });
    const cancelled = server.client.callTool({ name: 'skipped' }, { signal: canceller.signal });
    const third = server.client.callTool({ name: 'held' });

    await settleMessages(server);
    canceller.abort();
    await expect(cancelled).rejects.toThrow();
    await settleMessages(server);
    held.release();
    await first;
    await vi.waitFor(() =>
    {
      expect(held.contexts).toHaveLength(2);
    });
    held.release();
    await third;

    expect(skipped.contexts).toEqual([]);
  });

  it('passes the turn of a cancelled call on only once its clean-up ended', async () =>
  {
    const held = buildHeldSpecTool('held');
    const server = await startSpecServer([held.tool]);
    const canceller = new AbortController();
    const cancelled = server.client.callTool({ name: 'held' }, { signal: canceller.signal });
    const second = server.client.callTool({ name: 'held' });

    await settleMessages(server);
    canceller.abort();
    await expect(cancelled).rejects.toThrow();
    await settleMessages(server);

    expect(held.contexts).toHaveLength(1);

    held.release();
    await vi.waitFor(() =>
    {
      expect(held.contexts).toHaveLength(2);
    });
    held.release();
    await second;

    // Of the second call alone.
    expect(server.lines.filter((line) => line.includes('"content"'))).toHaveLength(1);
  });

  it('sends each activity of a call to a client that asked for progress, all before the answer', async () =>
  {
    const server = await startSpecServer([chattyTool]);
    const received: unknown[] = [];

    await server.client.callTool({ name: 'chatty' }, { onprogress: (progress) => received.push(progress) });

    expect(received).toEqual([
      { progress: 1, message: 'Reading' },
      { progress: 2, message: 'Proving 1/4' },
    ]);
    expect(server.lines.at(-1)).toContain('"content"');
  });

  it('sends no progress to a client that asked for none', async () =>
  {
    const server = await startSpecServer([chattyTool]);

    await server.client.callTool({ name: 'chatty' });

    expect(listProgressLines(server)).toEqual([]);
  });

  it('answers an exception of a tool as internal, writes its stack to stderr alone, and frees the turn', async () =>
  {
    const server = await startSpecServer([brokenTool]);

    const results: CallToolResult[] = [
      await server.client.callTool({ name: 'broken' }),
      await server.client.callTool({ name: 'broken' }),
    ];

    for (const result of results)
    {
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error: { code: 'internal' } });
    }

    expect(server.lines.join('\n')).not.toContain('A secret of the stack.');
    expect(server.notices).toHaveLength(2);
    expect(server.notices[0]).toMatch(/A secret of the stack\.\n +at /u);
  });

  it.each([
    { title: 'the input ends', end: (server: SpecServer) => server.input.end() },
    { title: 'bell is asked to stop', end: (server: SpecServer) => server.stop() },
    {
      title: 'the output breaks',
      end: (server: SpecServer) =>
      {
        server.breakOutput();
        // Its answer is the next write.
        server.client.listTools().catch(() => undefined);
      },
    },
  ])('aborts the calls when $title, and settles once their work ended', async (testCase) =>
  {
    const held = buildHeldSpecTool('held');
    const waiting = buildHeldSpecTool('waiting');
    const server = await startSpecServer([held.tool, waiting.tool]);

    server.client.callTool({ name: 'held' }).catch(() => undefined);
    server.client.callTool({ name: 'waiting' }).catch(() => undefined);
    await settleMessages(server);

    testCase.end(server);
    await waitForAbort(held.contexts[0]);

    expect(server.hasEnded()).toBe(false);

    held.release();
    await server.ended;

    expect(waiting.contexts).toEqual([]);
  });

  it('also ends a call whose id a later request of the client took', async () =>
  {
    const held = buildHeldSpecTool('held');
    const server = await startSpecServer([{ ...held.tool, takesTurn: false }]);
    const request = { jsonrpc: '2.0', id: 'same', method: 'tools/call', params: { name: 'held', arguments: {} } };

    server.input.write(`${JSON.stringify(request)}\n${JSON.stringify(request)}\n`);
    await settleMessages(server);
    server.input.end();

    for (const context of held.contexts)
    {
      await waitForAbort(context);
      held.release();
    }

    await server.ended;

    expect(held.contexts).toHaveLength(2);
  });

  it('reports a message it cannot read on stderr once, and goes on', async () =>
  {
    const server = await startSpecServer([greetTool]);

    server.input.write('{"jsonrpc":"1.0"}\n');
    await settleMessages(server);

    expect(server.notices).toEqual([expect.stringMatching(/^The connection to the MCP client: /u)]);
  });
});
