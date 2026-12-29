import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runChildProcess } from '@rattlebell/child-process/child-process';
import { describe, expect, it } from 'vitest';

import { checkerEnvironmentVariables } from '../checked-packages.fixtures.ts';
import { SPEC_READ_TOKEN } from '../private-check.fixtures.ts';

type CommandRun = {
  exitCode: number | null;
  // Of stdout and stderr, in the order they came.
  outputText: string;
  logEntries: unknown[];
};

// Starts the program as the image does, with nothing but these variables. A machine without the user checker ends the
// run after its first line, and one that has the user ends it at the credentials, since this environment holds none.
const runMainProgram = async (variables: Record<string, string>): Promise<CommandRun> =>
{
  const lines: string[] = [];
  const logEntries: unknown[] = [];
  const end = await runChildProcess({
    command: [process.execPath, join(import.meta.dirname, '../main.ts')],
    folderPath: tmpdir(),
    env: {
      ...checkerEnvironmentVariables,
      AWS_EC2_METADATA_DISABLED: 'true',
      AWS_CONFIG_FILE: '/no-config',
      AWS_SHARED_CREDENTIALS_FILE: '/no-credentials',
      ...variables,
    },
    onLine: (stream, line) =>
    {
      lines.push(line);

      if (stream === 'stdout')
      {
        logEntries.push(JSON.parse(line));
      }
    },
    timeout: { afterMs: 20_000, graceMs: 1000 },
  });

  return {
    exitCode: end.kind === 'exited' ? end.exitCode : null,
    outputText: lines.join('\n'),
    logEntries: logEntries,
  };
};

const time: unknown = expect.any(String);

describe('runCheckCommand', () =>
{
  it('logs the package of a check without a read token', async () =>
  {
    const run = await runMainProgram({});

    expect(run.exitCode).toBe(1);
    expect(run.logEntries[0]).toEqual({
      time: time,
      runId: 'run-7f3a',
      event: 'run-started',
      name: 'acme__parser',
      version: '1.4.0',
      compiler: checkerEnvironmentVariables['PLATFORM_CHECK_COMPILER'],
      timeoutSeconds: 3600,
    });
  });

  it('logs the start of a check with a read token without its package and its token', async () =>
  {
    const run = await runMainProgram({ PLATFORM_CHECK_READ_TOKEN: SPEC_READ_TOKEN });

    expect(run.exitCode).toBe(1);
    expect(run.logEntries[0]).toEqual({ time: time, runId: 'run-7f3a', event: 'run-started' });
    expect(run.outputText).not.toContain('acme__parser');
    expect(run.outputText).not.toContain(SPEC_READ_TOKEN);
  });

  it('ends for a malformed read token with the name of its variable alone', async () =>
  {
    const run = await runMainProgram({ PLATFORM_CHECK_READ_TOKEN: `${SPEC_READ_TOKEN} twice` });

    expect(run.exitCode).toBe(1);
    expect(run.logEntries).toEqual([
      { time: time, runId: null, event: 'environment-invalid', variableNames: ['PLATFORM_CHECK_READ_TOKEN'] },
    ]);
    expect(run.outputText).not.toContain(SPEC_READ_TOKEN);
  });
}, 30_000);
