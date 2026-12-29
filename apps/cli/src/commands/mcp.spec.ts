import { PassThrough } from 'node:stream';

import { describe, expect, it } from 'vitest';

import type { CommandContext, ProtocolHost } from '../command.ts';

import { getSpecError } from '../testing/bell-result.ts';
import { buildRecordingSpecContext, listSpecNoticeTexts } from '../testing/command-context.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { mcpCommand } from './mcp.ts';

const INPUT = { options: { folder: null }, positionals: [] };

// A client that ends its session at once.
const leavingHost: ProtocolHost = {
  openConnection: () =>
  {
    return { input: new PassThrough().end(), output: new PassThrough(), stopSignal: new AbortController().signal };
  },
  openCallContext: () =>
  {
    throw new Error('The client called no tool.');
  },
};

const buildSpecProgramTerminal = (isInteractive: boolean): CommandContext['programTerminal'] =>
{
  return {
    isInteractive: isInteractive,
    isInterruptShared: isInteractive,
    release: () => undefined,
    writeLine: () => undefined,
  };
};

const listNoticesOfRun = async (isInteractive: boolean): Promise<string[]> =>
{
  const { context, reportedEvents } = buildRecordingSpecContext({ cwd: await createTemporaryFolder(), answers: [] });

  const outcome = await mcpCommand.run(INPUT, {
    ...context,
    programTerminal: buildSpecProgramTerminal(isInteractive),
    protocolHost: leavingHost,
  });

  expect(outcome).toEqual({ success: true, value: null });

  return listSpecNoticeTexts(reportedEvents);
};

describe('mcpCommand', () =>
{
  it('refuses a run whose stdout holds its outcome, as with --json', async () =>
  {
    const { context } = buildRecordingSpecContext({ cwd: '/project', answers: [] });

    expect(getSpecError(await mcpCommand.run(INPUT, context)).code).toBe('invalid-request');
  });

  it('tells a person at a terminal that it waits for a client, and a client nothing', async () =>
  {
    expect(await listNoticesOfRun(true)).toEqual([
      expect.stringContaining('waits for an MCP client on stdin'),
    ]);
    expect((await listNoticesOfRun(true))[0]).toContain('https://rattlebell.com/docs/mcp');
    expect(await listNoticesOfRun(false)).toEqual([]);
  });
});
