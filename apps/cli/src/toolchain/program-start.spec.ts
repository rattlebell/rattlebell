import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { CommandEvent } from '../command.ts';
import type { RunningScript } from '../resolve/running-scripts.ts';

import { scriptNameSchema } from '@rattlebell/contract/names';

import { formatRunningScripts, RUNNING_SCRIPTS_VARIABLE } from '../resolve/running-scripts.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { createProgramStart, runHostProcess } from './program-start.ts';

const specEnv = { PATH: '/usr/bin:/bin' };

const refuseSpecEvent = (event: CommandEvent): never =>
{
  throw new Error(`Nothing is reported here, and got ${event.kind}.`);
};

const refuseSpecLine = (text: string): never =>
{
  throw new Error(`Nothing is written here, and got ${text}.`);
};

describe('createProgramStart', () =>
{
  const sharedScript: RunningScript = {
    projectFolderPath: '/work/app',
    name: scriptNameSchema.parse('dev'),
    isInterruptShared: true,
  };
  const unsharedScript: RunningScript = { ...sharedScript, isInterruptShared: false };

  it.skipIf(process.platform === 'win32').each<{
    title: string;
    isInterruptShared: boolean;
    scripts: RunningScript[];
    signals: string;
  }>([
    {
      title: 'passes SIGINT on where nothing else sends it',
      isInterruptShared: false,
      scripts: [unsharedScript],
      signals: 'ready\nINT\nTERM\n',
    },
    { title: 'keeps SIGINT to itself at a terminal', isInterruptShared: true, scripts: [], signals: 'ready\nTERM\n' },
    {
      title: 'keeps SIGINT to itself below a script whose group gets it, however deep',
      isInterruptShared: false,
      scripts: [sharedScript, unsharedScript],
      signals: 'ready\nTERM\n',
    },
  ])('$title', async (testCase) =>
  {
    const folderPath = await createTemporaryFolder();
    const signalsPath = join(folderPath, 'signals');
    const startProgram = createProgramStart({
      env: { [RUNNING_SCRIPTS_VARIABLE]: formatRunningScripts(testCase.scripts) },
      programTerminal: {
        isInteractive: false,
        isInterruptShared: testCase.isInterruptShared,
        release: () =>
        {},
        writeLine: refuseSpecLine,
      },
      report: refuseSpecEvent,
    });
    const running = startProgram({
      command: [
        '/bin/sh',
        '-c',
        `trap 'echo INT >> signals' INT; trap 'echo TERM >> signals; exit 7' TERM; echo ready > signals; while :; do sleep 0.05; done`,
      ],
      folderPath: folderPath,
      env: specEnv,
    });

    await vi.waitFor(async () => expect(await readFile(signalsPath, 'utf8')).toBe('ready\n'), 4000);
    process.emit('SIGINT', 'SIGINT');

    if (testCase.signals.includes('INT'))
    {
      await vi.waitFor(async () => expect(await readFile(signalsPath, 'utf8')).toBe('ready\nINT\n'), 4000);
    }

    process.emit('SIGTERM', 'SIGTERM');

    expect(await running).toEqual({ kind: 'exited', exitCode: 7 });
    expect(await readFile(signalsPath, 'utf8')).toBe(testCase.signals);
  });
});

describe('runHostProcess', () =>
{
  it('reports each line of the process where no terminal is free for it', async () =>
  {
    const events: CommandEvent[] = [];

    const end = await runHostProcess({
      startProgram: createProgramStart({
        env: {},
        programTerminal: null,
        report: (event) =>
        {
          events.push(event);
        },
      }),
      command: [process.execPath, '--eval', `console.log('one'); process.exitCode = 3;`],
      folderPath: await createTemporaryFolder(),
      env: specEnv,
      refusedFix: 'Run it elsewhere.',
    });

    expect(getSpecValue(end)).toEqual({ kind: 'exited', exitCode: 3 });
    expect(events).toEqual([{ kind: 'program-output', stream: 'stdout', line: 'one' }]);
  });

  it('leaves the terminal to the process, once bell took its own line off it', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const calls: string[] = [];

    const end = await runHostProcess({
      startProgram: createProgramStart({
        env: {},
        programTerminal: {
          isInteractive: false,
          isInterruptShared: false,
          release: () =>
          {
            calls.push('release');
          },
          writeLine: (text) =>
          {
            calls.push(text);
          },
        },
        report: refuseSpecEvent,
      }),
      command: [
        process.execPath,
        '--eval',
        `require('node:fs').writeFileSync('seen', process.argv[1]); process.exitCode = 4;`,
        'ada',
      ],
      folderPath: folderPath,
      env: specEnv,
      refusedFix: 'Run it elsewhere.',
    });

    expect(getSpecValue(end)).toEqual({ kind: 'exited', exitCode: 4 });
    expect(await readFile(join(folderPath, 'seen'), 'utf8')).toBe('ada');
    expect(calls).toEqual(['release']);
  });

  it('answers host-unsupported with the fix it is given where the system starts nothing', async () =>
  {
    const end = await runHostProcess({
      startProgram: createProgramStart({ env: {}, programTerminal: null, report: refuseSpecEvent }),
      command: ['/nowhere/program', 'secret'],
      folderPath: await createTemporaryFolder(),
      env: specEnv,
      refusedFix: 'Run it elsewhere.',
    });

    expect(getSpecError(end)).toEqual({
      code: 'host-unsupported',
      message: 'The system refused to start /nowhere/program: ENOENT.',
      fix: 'Run it elsewhere.',
    });
  });
});
