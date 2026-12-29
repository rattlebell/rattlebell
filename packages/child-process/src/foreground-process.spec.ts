import { channel } from 'node:diagnostics_channel';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { UnboundedProcessOutcome } from './foreground-process.ts';

import { processEndToExitStatus, runForegroundProcess } from './foreground-process.ts';
import { stopSignals } from './interrupt.ts';
import { createTemporaryFolder } from './temporary-folder.fixtures.ts';

const runSpecScript = (params: {
  script: string;
  folderPath: string;
  isInterruptShared: boolean;
}): Promise<UnboundedProcessOutcome> =>
{
  return runForegroundProcess({
    command: ['/bin/sh', '-c', params.script],
    folderPath: params.folderPath,
    env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin' },
    isInterruptShared: params.isInterruptShared,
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

const listenerCounts = (): number[] => stopSignals.map((signal) => process.listenerCount(signal));

describe('runForegroundProcess', () =>
{
  it('already listens for a stop when Node creates the child, then lets go on exit', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const before = listenerCounts();
    const during: number[][] = [];
    // At this point spawn has not returned yet. Checking here needs no race between two processes.
    const starts = channel('child_process');
    const record = (): void =>
    {
      during.push(listenerCounts());
    };

    starts.subscribe(record);
    try
    {
      const outcome = await runForegroundProcess({
        command: [process.execPath, '-e', 'process.exitCode = 7'],
        folderPath: folderPath,
        env: {},
        isInterruptShared: true,
      });

      expect(outcome).toEqual({ kind: 'exited', exitCode: 7 });
    }
    finally
    {
      starts.unsubscribe(record);
    }

    expect(during).toEqual([before.map((count) => count + 1)]);
    expect(listenerCounts()).toEqual(before);
  });

  it('lets go of every signal when spawn throws synchronously', async () =>
  {
    const before = listenerCounts();

    await expect(runForegroundProcess({
      command: [process.execPath, 'bad\u0000argument'],
      folderPath: await createTemporaryFolder(),
      env: {},
      isInterruptShared: false,
    })).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_VALUE' });
    expect(listenerCounts()).toEqual(before);
  });

  it('runs the child in the folder with the environment given alone, and answers its exit code', async () =>
  {
    const folderPath = await createTemporaryFolder();

    const outcome = await runForegroundProcess({
      command: [
        process.execPath,
        '-e',
        `require('node:fs').writeFileSync('seen', process.env.GREETING + ' ' + process.env.HOME);
process.exitCode = 3;`,
      ],
      folderPath: folderPath,
      env: { GREETING: 'hello' },
      isInterruptShared: false,
    });

    expect(outcome).toEqual({ kind: 'exited', exitCode: 3 });
    expect(await readFile(join(folderPath, 'seen'), 'utf8')).toBe('hello undefined');
  });

  it('answers the error code of a missing program', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const before = listenerCounts();

    const outcome = await runForegroundProcess({
      command: [join(folderPath, 'missing')],
      folderPath: folderPath,
      env: {},
      isInterruptShared: false,
    });

    expect(outcome).toEqual({ kind: 'not-started', errorCode: 'ENOENT' });
    expect(listenerCounts()).toEqual(before);
  });

  // The console of Windows gives the child the Ctrl+C, and a signal bell hands on would end the child at once.
  it.runIf(process.platform === 'win32')('stays until the child ended, and hands no signal on, on Windows', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const listenersBefore = process.listenerCount('SIGINT');
    const running = runForegroundProcess({
      command: [
        process.execPath,
        '-e',
        `require('node:fs').writeFileSync('signals', 'ready');
setTimeout(() => { process.exitCode = 7; }, 300);`,
      ],
      folderPath: folderPath,
      env: {},
      isInterruptShared: false,
    });

    await vi.waitFor(async () => expect(await readSignals(folderPath)).toBe('ready'), 5000);
    process.emit('SIGINT', 'SIGINT');
    process.emit('SIGTERM', 'SIGTERM');

    expect(await running).toEqual({ kind: 'exited', exitCode: 7 });
    expect(process.listenerCount('SIGINT')).toBe(listenersBefore);
  });
});

describe.skipIf(process.platform === 'win32')('runForegroundProcess with the signals and the rights of POSIX', () =>
{
  it('answers the signal that ended the child', async () =>
  {
    const outcome = await runSpecScript({
      script: 'kill -KILL $$',
      folderPath: await createTemporaryFolder(),
      isInterruptShared: false,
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
      isInterruptShared: false,
    });

    expect(outcome).toEqual({ kind: 'not-started', errorCode: 'EACCES' });
  });

  it.each([
    { title: 'passes SIGINT on where no terminal does', isInterruptShared: false, signals: 'ready\nINT\nTERM\n' },
    { title: 'keeps SIGINT to itself where a terminal sends it', isInterruptShared: true, signals: 'ready\nTERM\n' },
  ])('$title, and waits for the end the child picks', async (testCase) =>
  {
    const folderPath = await createTemporaryFolder();
    const listenersBefore = process.listenerCount('SIGINT');
    const running = runSpecScript({
      script: SIGNAL_SCRIPT,
      folderPath: folderPath,
      isInterruptShared: testCase.isInterruptShared,
    });

    await vi.waitFor(async () => expect(await readSignals(folderPath)).toBe('ready\n'), 5000);
    process.emit('SIGINT', 'SIGINT');

    if (!testCase.isInterruptShared)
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
