import type { BellError } from '@rattlebell/contract/errors';

import { expect } from 'vitest';

import { runBell } from '../main.ts';
import { buildRecordedTerminalOutput } from './terminal-output.ts';
import { buildFakeUpdateNoticeSources } from './update-notice-sources.ts';

export type RunBellParams = Parameters<typeof runBell>[0];

type SpecBellParams = Partial<RunBellParams> & Pick<RunBellParams, 'argv' | 'commandEntries' | 'buildContext'>;

export type SpecBellRun = {
  exitStatus: number;
  stdout: string;
  stderr: string;
};

// A run off a terminal with no check for a newer bell kept, but for what a caller states.
export const startSpecBell = (params: SpecBellParams & Pick<RunBellParams, 'output'>): Promise<number> =>
{
  return runBell({
    env: {},
    screens: { stdout: null, stderr: null },
    terminalInput: null,
    programStreams: { isInteractive: false, isInterruptShared: false },
    programName: 'b',
    animationSeed: 0,
    install: { description: null, updateText: 'Update with: brew upgrade rattlebell' },
    updateNotice: buildFakeUpdateNoticeSources({
      kept: null,
      answer: Promise.resolve(null),
      now: new Date('2026-12-21T12:00:00.000Z'),
    }).sources,
    ...params,
  });
};

// Such a run to its end, with all it wrote.
export const runSpecBell = async (params: Omit<SpecBellParams, 'output'>): Promise<SpecBellRun> =>
{
  const recorded = buildRecordedTerminalOutput();
  const exitStatus = await startSpecBell({ ...params, output: recorded.output });

  return { exitStatus: exitStatus, stdout: recorded.stdout.join(''), stderr: recorded.stderr.join('') };
};

export const getSpecRunResult = <TResult>(run: SpecBellRun): TResult =>
{
  // The text is what bell writes under --json for a run of the command whose result the caller names.
  return (JSON.parse(run.stdout) as { result: TResult; }).result;
};

export const getSpecRunError = (run: SpecBellRun): BellError =>
{
  expect(run.exitStatus).toBe(1);

  // The text is what bell writes under --json for an error.
  return (JSON.parse(run.stdout) as { error: BellError; }).error;
};
