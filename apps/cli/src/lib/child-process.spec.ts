import { realpath } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import type { ChildProcessOutcome } from './child-process.ts';

import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { buildChildProcessEnv, formatChildProcessOutcome, runChildProcess } from './child-process.ts';

type SpecLine = {
  stream: 'stdout' | 'stderr';
  line: string;
};

const runSpecScript = async (params: {
  script: string;
  folderPath: string;
  timeoutMs: number | null;
  graceMs?: number;
}): Promise<{ outcome: ChildProcessOutcome; lines: SpecLine[]; }> =>
{
  const lines: SpecLine[] = [];
  const childProcess = {
    command: ['/bin/sh', '-c', params.script],
    folderPath: params.folderPath,
    env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin' },
    onLine: (stream: 'stdout' | 'stderr', line: string): void =>
    {
      lines.push({ stream: stream, line: line });
    },
    timeoutMs: params.timeoutMs,
  };

  const outcome = params.graceMs === undefined
    ? await runChildProcess(childProcess)
    : await runChildProcess({ ...childProcess, graceMs: params.graceMs });

  return { outcome: outcome, lines: lines };
};

describe('buildChildProcessEnv', () =>
{
  it('drops every RATTLEBELL_ variable and keeps the others', () =>
  {
    const env = buildChildProcessEnv({
      RATTLEBELL_TOKEN: 'secret',
      RATTLEBELL_REGISTRY: 'https://registry.example.com',
      PATH: '/usr/bin',
      SPEC_EXIT_CODE: '0',
    });

    expect(env).toEqual({ PATH: '/usr/bin', SPEC_EXIT_CODE: '0' });
  });
});

describe('formatChildProcessOutcome', () =>
{
  it.each<{ outcome: ChildProcessOutcome; text: string; }>([
    { outcome: { kind: 'exited', exitCode: 1 }, text: 'exited with the code 1' },
    { outcome: { kind: 'killed', signal: 'SIGTERM' }, text: 'was killed by the signal SIGTERM' },
    { outcome: { kind: 'timed-out' }, text: 'was stopped by its timeout' },
    { outcome: { kind: 'not-started', errorCode: 'ENOENT' }, text: 'could not start: ENOENT' },
  ])('formats $outcome.kind as "$text"', (testCase) =>
  {
    expect(formatChildProcessOutcome(testCase.outcome)).toBe(testCase.text);
  });
});

describe('runChildProcess', () =>
{
  it('reports each line of both streams in the folder given and answers the exit code', async () =>
  {
    const folderPath = await realpath(await createTemporaryFolder());

    const run = await runSpecScript({
      script: 'pwd; echo one; echo warning >&2; echo two; exit 3',
      folderPath: folderPath,
      timeoutMs: null,
    });

    expect(run.outcome).toEqual({ kind: 'exited', exitCode: 3 });
    expect(run.lines.filter((line) => line.stream === 'stdout')).toEqual([
      { stream: 'stdout', line: folderPath },
      { stream: 'stdout', line: 'one' },
      { stream: 'stdout', line: 'two' },
    ]);
    expect(run.lines.filter((line) => line.stream === 'stderr')).toEqual([{ stream: 'stderr', line: 'warning' }]);
  });

  it('passes the env given and no other variable', async () =>
  {
    const run = await runSpecScript({
      script: 'echo "${RATTLEBELL_SPEC_VARIABLE:-unset}"',
      folderPath: await createTemporaryFolder(),
      timeoutMs: null,
    });

    expect(run.lines).toEqual([{ stream: 'stdout', line: 'unset' }]);
  });

  it('answers killed with the signal that ended the child', async () =>
  {
    const run = await runSpecScript({
      script: 'kill -TERM $$',
      folderPath: await createTemporaryFolder(),
      timeoutMs: null,
    });

    expect(run.outcome).toEqual({ kind: 'killed', signal: 'SIGTERM' });
  });

  it('answers not-started with the error code for a missing executable', async () =>
  {
    const outcome = await runChildProcess({
      command: ['/nowhere/missing-executable'],
      folderPath: await createTemporaryFolder(),
      env: {},
      onLine: () =>
      {
        throw new Error('A child that never started wrote a line.');
      },
      timeoutMs: null,
    });

    expect(outcome).toEqual({ kind: 'not-started', errorCode: 'ENOENT' });
  });

  it('answers the exit code of a child that ends before its timeout', async () =>
  {
    const run = await runSpecScript({
      script: 'exit 0',
      folderPath: await createTemporaryFolder(),
      timeoutMs: 10_000,
    });

    expect(run.outcome).toEqual({ kind: 'exited', exitCode: 0 });
  });

  it('sends SIGINT on the timeout and answers timed-out', async () =>
  {
    const startedAt = Date.now();

    const run = await runSpecScript({
      script: 'echo started; exec sleep 30',
      folderPath: await createTemporaryFolder(),
      timeoutMs: 200,
    });

    expect(run.outcome).toEqual({ kind: 'timed-out' });
    expect(run.lines).toEqual([{ stream: 'stdout', line: 'started' }]);
    expect(Date.now() - startedAt).toBeLessThan(5000);
  });

  it('kills a child that ignores SIGINT once the grace passed, and answers timed-out', async () =>
  {
    const startedAt = Date.now();

    const run = await runSpecScript({
      script: 'trap "" INT; exec sleep 30',
      folderPath: await createTemporaryFolder(),
      timeoutMs: 200,
      graceMs: 300,
    });

    expect(run.outcome).toEqual({ kind: 'timed-out' });
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(500);
    expect(Date.now() - startedAt).toBeLessThan(5000);
  });
});
