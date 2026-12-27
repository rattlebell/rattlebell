import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { CommandEvent } from '../command.ts';
import type { RunningScript } from '../resolve/running-scripts.ts';

import { scriptNameSchema } from '@rattlebell/contract/names';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { listSharedSignals, runHostProcess } from './program-start.ts';

const specEnv = { PATH: '/usr/bin:/bin' };

const refuseSpecEvent = (event: CommandEvent): never =>
{
  throw new Error(`Nothing is reported here, and got ${event.kind}.`);
};

describe('listSharedSignals', () =>
{
  const groupScript: RunningScript = {
    projectFolderPath: '/work/app',
    name: scriptNameSchema.parse('dev'),
    isGroupSignaled: true,
  };
  const terminalScript: RunningScript = { ...groupScript, isGroupSignaled: false };

  it.each<{ title: string; isInterruptShared: boolean; scripts: RunningScript[]; signals: NodeJS.Signals[]; }>([
    { title: 'none away from a terminal', isInterruptShared: false, scripts: [], signals: [] },
    { title: 'SIGINT at a terminal', isInterruptShared: true, scripts: [terminalScript], signals: ['SIGINT'] },
    {
      title: 'every one below a script that is signaled as a group, however deep',
      isInterruptShared: false,
      scripts: [groupScript, terminalScript],
      signals: ['SIGINT', 'SIGTERM', 'SIGHUP'],
    },
  ])('answers $title', (testCase) =>
  {
    expect(listSharedSignals(testCase.isInterruptShared, testCase.scripts)).toEqual(testCase.signals);
  });
});

describe('runHostProcess', () =>
{
  it('reports each line of the process where no terminal is free for it', async () =>
  {
    const events: CommandEvent[] = [];

    const end = await runHostProcess({
      context: {
        env: {},
        programTerminal: null,
        report: (event) =>
        {
          events.push(event);
        },
      },
      command: ['/bin/sh', '-c', 'echo one; exit 3'],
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
      context: {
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
      },
      command: ['/bin/sh', '-c', 'echo "$1" > seen; exit 4', 'sh', 'ada'],
      folderPath: folderPath,
      env: specEnv,
      refusedFix: 'Run it elsewhere.',
    });

    expect(getSpecValue(end)).toEqual({ kind: 'exited', exitCode: 4 });
    expect(await readFile(join(folderPath, 'seen'), 'utf8')).toBe('ada\n');
    expect(calls).toEqual(['release']);
  });

  it('answers host-unsupported with the fix it is given where the system starts nothing', async () =>
  {
    const end = await runHostProcess({
      context: { env: {}, programTerminal: null, report: refuseSpecEvent },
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
