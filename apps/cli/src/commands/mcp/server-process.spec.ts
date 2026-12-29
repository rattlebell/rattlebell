import type { ChildProcessWithoutNullStreams } from 'node:child_process';

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { text } from 'node:stream/consumers';

import { describe, expect, it, onTestFinished } from 'vitest';

import { buildChildProcessEnv } from '@rattlebell/child-process/child-process';
import { isProcessRunning } from '@rattlebell/child-process/process-state.fixtures';
import { parseJsonText } from '@rattlebell/contract/json-text';

import type { SpecMcpClient } from '../../testing/mcp-client.ts';
import type { ProgramCommand } from '../../update-notice/notice.ts';

import { readProcessEnvironment } from '../../lib/process-environment.ts';
import { specBellCommand, specMcpServerCommand } from '../../testing/bell-process.ts';
import { connectSpecMcpClient } from '../../testing/mcp-client.ts';
import { createTemporaryFolder } from '../../testing/temporary-folder.ts';

// Each case starts several processes, and a runner of Windows takes a while for each.
const CASE_TIMEOUT_MS = 120_000;

type SpecServerProcess = {
  server: ChildProcessWithoutNullStreams;
  // The exit code and the signal, of which one is null.
  ended: Promise<unknown[]>;
};

const startServerProcess = async (command: ProgramCommand, commandArguments: string[]): Promise<SpecServerProcess> =>
{
  const [executablePath, ...programArguments] = command;
  const server = spawn(executablePath, [...programArguments, ...commandArguments], {
    cwd: await createTemporaryFolder(),
    env: {
      ...buildChildProcessEnv(readProcessEnvironment()),
      RATTLEBELL_HOME: await createTemporaryFolder(),
      RATTLEBELL_UPDATE_NOTICE: 'off',
    },
  });

  const ended = once(server, 'exit');

  // Runs before the removal of both folders, and Windows removes none that is the folder of a running process.
  onTestFinished(async () =>
  {
    server.kill('SIGKILL');
    await ended;
  });

  return { server: server, ended: ended };
};

const connectToProcess = (server: ChildProcessWithoutNullStreams): Promise<SpecMcpClient> =>
{
  return connectSpecMcpClient({ input: server.stdin, output: server.stdout });
};

type RunningCall = {
  // Of the child the tool started.
  childPid: number;
  canceller: AbortController;
  answer: Promise<unknown>;
};

// Settles once the child of the call runs.
const callChildTool = async (client: SpecMcpClient['client'], toolName: string): Promise<RunningCall> =>
{
  const { promise: firstLine, resolve: noteLine } = Promise.withResolvers<string>();
  const canceller = new AbortController();
  const answer = client.callTool({ name: toolName }, {
    signal: canceller.signal,
    onprogress: (progress) =>
    {
      noteLine(progress.message ?? '');
    },
  });

  // Each case that ends the connection leaves the call without an answer.
  answer.catch(() => undefined);

  return { childPid: Number(await firstLine), canceller: canceller, answer: answer };
};

describe('bell mcp as a process of its own', { timeout: CASE_TIMEOUT_MS }, () =>
{
  it('opens a session over its pipes, and ends with 0 once stdin ends', async () =>
  {
    const { server, ended } = await startServerProcess(specBellCommand, ['mcp']);
    const { client } = await connectToProcess(server);

    expect(client.getServerVersion()?.name).toBe('bell');

    server.stdin.end();

    expect(await ended).toEqual([0, null]);
  });

  it('refuses --json before it serves', async () =>
  {
    const { server, ended } = await startServerProcess(specBellCommand, ['mcp', '--json']);
    const stdout = text(server.stdout);

    expect(await ended).toEqual([1, null]);
    expect(JSON.parse(await stdout)).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
  });

  it('writes nothing but messages of the protocol to stdout while a call reports notices and lines of a child', async () =>
  {
    const { server, ended } = await startServerProcess(specMcpServerCommand, []);
    const { client, lines } = await connectToProcess(server);

    const result = await client.callTool({ name: 'noisy_child' }, { onprogress: () => undefined });

    server.stdin.end();
    await ended;

    expect(result.structuredContent).toMatchObject({ untrusted: { notices: ['A child starts.'] } });
    // The session, the two lines of the child as progress, and the answer.
    expect(lines).toHaveLength(4);

    for (const line of lines)
    {
      expect(parseJsonText(line)).toMatchObject({ jsonrpc: '2.0' });
    }
  });

  it('ends the child of a cancelled call, and only then runs the next one', async () =>
  {
    const { server } = await startServerProcess(specMcpServerCommand, []);
    const { client } = await connectToProcess(server);
    const call = await callChildTool(client, 'idle_child');

    expect(isProcessRunning(call.childPid)).toBe(true);

    call.canceller.abort();
    await expect(call.answer).rejects.toThrow();
    await client.callTool({ name: 'noisy_child' });

    expect(isProcessRunning(call.childPid)).toBe(false);
  });

  it('leaves no child of a client that goes away with every pipe, also where a call breaks then', async () =>
  {
    const { server, ended } = await startServerProcess(specMcpServerCommand, []);
    const { client } = await connectToProcess(server);
    const call = await callChildTool(client, 'breaking_child');

    server.stdin.destroy();
    server.stdout.destroy();
    server.stderr.destroy();

    expect(await ended).toEqual([0, null]);
    expect(isProcessRunning(call.childPid)).toBe(false);
  });

  // Windows ends a process by a signal at once.
  it.skipIf(process.platform === 'win32')('leaves no child at the first SIGTERM, while stdin is open', async () =>
  {
    const { server, ended } = await startServerProcess(specMcpServerCommand, []);
    const { client } = await connectToProcess(server);
    const call = await callChildTool(client, 'idle_child');

    server.kill('SIGTERM');

    expect(await ended).toEqual([0, null]);
    expect(isProcessRunning(call.childPid)).toBe(false);
  });
});
