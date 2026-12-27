import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { UnboundedProcessOutcome } from './foreground-process.ts';

import { processEndToExitStatus, runForegroundProcess } from './foreground-process.ts';
import { createTemporaryFolder } from './temporary-folder.fixtures.ts';

const runSpecScript = (params: {
  script: string;
  folderPath: string;
  sharedSignals: NodeJS.Signals[];
}): Promise<UnboundedProcessOutcome> =>
{
  return runForegroundProcess({
    command: ['/bin/sh', '-c', params.script],
    folderPath: params.folderPath,
    env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', GREETING: 'hello' },
    sharedSignals: params.sharedSignals,
  });
};

// Notes each signal it gets and ends on SIGTERM alone.
const SIGNAL_SCRIPT = `trap 'echo INT >> signals' INT
trap 'echo TERM >> signals; exit 7' TERM
echo ready > signals
while :; do sleep 0.05; done`;

const readSignals = async (folderPath: string): Promise<string> =>
{
  return readFile(join(folderPath, 'signals'), 'utf8').catch(() => '');
};

describe('runForegroundProcess', () =>
{
  it('runs the child in the folder with the environment given alone, and answers its exit code', async () =>
  {
    const folderPath = await createTemporaryFolder();

    const outcome = await runSpecScript({
      script: 'printf "%s %s" "$GREETING" "$HOME" > seen; exit 3',
      folderPath: folderPath,
      sharedSignals: [],
    });

    expect(outcome).toEqual({ kind: 'exited', exitCode: 3 });
    expect(await readFile(join(folderPath, 'seen'), 'utf8')).toBe('hello ');
  });

  it('answers the signal that ended the child', async () =>
  {
    const outcome = await runSpecScript({
      script: 'kill -KILL $$',
      folderPath: await createTemporaryFolder(),
      sharedSignals: [],
    });

    expect(outcome).toEqual({ kind: 'killed', signal: 'SIGKILL' });
  });

  it('answers the error code of a program the system does not start', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const filePath = join(folderPath, 'program');
    await writeFile(filePath, 'no program', { mode: 0o644 });

    const outcome = await runForegroundProcess({
      command: [filePath],
      folderPath: folderPath,
      env: {},
      sharedSignals: [],
    });

    expect(outcome).toEqual({ kind: 'not-started', errorCode: 'EACCES' });
  });

  it.each<{ title: string; sharedSignals: NodeJS.Signals[]; signals: string; }>([
    { title: 'passes on each signal the group does not get', sharedSignals: [], signals: 'ready\nINT\nTERM\n' },
    { title: 'keeps a signal the group gets to itself', sharedSignals: ['SIGINT'], signals: 'ready\nTERM\n' },
  ])('$title, and waits for the end the child picks', async (testCase) =>
  {
    const folderPath = await createTemporaryFolder();
    const listenersBefore = process.listenerCount('SIGINT');
    const running = runSpecScript({
      script: SIGNAL_SCRIPT,
      folderPath: folderPath,
      sharedSignals: testCase.sharedSignals,
    });

    await vi.waitFor(async () => expect(await readSignals(folderPath)).toBe('ready\n'), 5000);
    process.emit('SIGINT', 'SIGINT');

    if (!testCase.sharedSignals.includes('SIGINT'))
    {
      await vi.waitFor(async () => expect(await readSignals(folderPath)).toBe('ready\nINT\n'), 5000);
    }

    process.emit('SIGTERM', 'SIGTERM');

    expect(await running).toEqual({ kind: 'exited', exitCode: 7 });
    expect(await readSignals(folderPath)).toBe(testCase.signals);
    expect(process.listenerCount('SIGINT')).toBe(listenersBefore);
  });
});

describe('processEndToExitStatus', () =>
{
  it('answers the exit code, and 128 plus the number of a signal', () =>
  {
    expect(processEndToExitStatus({ kind: 'exited', exitCode: 3 })).toBe(3);
    expect(processEndToExitStatus({ kind: 'killed', signal: 'SIGINT' })).toBe(130);
    expect(processEndToExitStatus({ kind: 'killed', signal: 'SIGTERM' })).toBe(143);
  });
});
