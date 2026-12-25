import type { ChildProcessTimeout } from '@rattlebell/child-process/child-process';

import type { DirectStepEnd } from '../../resolve/direct/outcome.ts';
import type { DirectStep } from '../../resolve/direct/plan.ts';

import { lstat, mkdir } from 'node:fs/promises';
import { availableParallelism, totalmem } from 'node:os';
import { dirname } from 'node:path';

import { runChildProcess } from '@rattlebell/child-process/child-process';

// The whole environment of a step, as the rules of Rattle set it. No variable of the shell reaches the compiler.
const STEP_ENV = {
  GLIBC_TUNABLES: 'glibc.malloc.top_pad=67108864:glibc.malloc.hugetlb=1:glibc.malloc.tcache_count=1000',
};

// A step without a bound of its own still gets the grace of a stop.
const STOP_GRACE_MS = 2000;

const BYTES_PER_MEGABYTE = 1024 * 1024;

type StepLine = {
  stream: 'stdout' | 'stderr';
  line: string;
};

// Gets what a step printed once it ended, so the lines of two steps never mix.
export type DirectStepReporter = (step: DirectStep, lines: StepLine[]) => void;

// Two thirds of the memory of the machine, or of the container bell runs in, as Bazel hands out.
const getMemoryBudgetMegabytes = (): number =>
{
  const constrainedBytes = process.constrainedMemory();
  const machineBytes = constrainedBytes > 0 ? Math.min(constrainedBytes, totalmem()) : totalmem();

  return Math.floor(machineBytes / BYTES_PER_MEGABYTE * 2 / 3);
};

const isRegularFile = async (path: string): Promise<boolean> =>
{
  try
  {
    return (await lstat(path)).isFile();
  }
  catch
  {
    return false;
  }
};

const findMissingOutput = async (step: DirectStep): Promise<string | null> =>
{
  for (const path of step.outputPaths)
  {
    if (!(await isRegularFile(path)))
    {
      return path;
    }
  }

  return null;
};

const runStep = async (params: {
  step: DirectStep;
  compilerPath: string;
  workspaceFolderPath: string;
  timeout: ChildProcessTimeout | null;
  report: DirectStepReporter;
}): Promise<DirectStepEnd> =>
{
  const { step } = params;

  for (const path of step.outputPaths)
  {
    await mkdir(dirname(path), { recursive: true });
  }

  if (step.cacheFolderPath !== null)
  {
    // Not recursive, so a folder that stands there already ends the run: the prover would trust what it holds.
    await mkdir(step.cacheFolderPath);
  }

  const lines: StepLine[] = [];
  const outcome = await runChildProcess({
    command: [params.compilerPath, ...step.arguments],
    folderPath: params.workspaceFolderPath,
    env: STEP_ENV,
    timeout: params.timeout,
    onLine: (stream, line) =>
    {
      lines.push({ stream: stream, line: line });
    },
  });

  params.report(step, lines);

  if (outcome.kind === 'timed-out')
  {
    return { kind: 'stopped', by: 'timeout' };
  }

  const stderrText = lines.filter((it) => it.stream === 'stderr').map((it) => `${it.line}\n`).join('');

  if (outcome.kind !== 'exited' || outcome.exitCode !== 0)
  {
    return { kind: 'failed', outcome: outcome, stderrText: stderrText, missingOutputPath: null };
  }

  const missingOutputPath = await findMissingOutput(step);

  return missingOutputPath === null
    ? { kind: 'succeeded' }
    : { kind: 'failed', outcome: outcome, stderrText: stderrText, missingOutputPath: missingOutputPath };
};

// What is left of the timeout since the start; 0 or less once it is over.
export const shortenTimeout = (
  timeout: ChildProcessTimeout | null,
  startedMs: number,
): ChildProcessTimeout | null =>
{
  return timeout === null
    ? null
    : { afterMs: Math.floor(timeout.afterMs - (performance.now() - startedMs)), graceMs: STOP_GRACE_MS };
};

// Runs each step once every step it needs succeeded, side by side as far as the processors and the memory go, and goes
// on after a failure with what does not need the failed step, as Bazel does under --keep_going. The end of each step
// stands under its id.
export const runDirectSteps = async (params: {
  // Each after the steps it needs.
  steps: DirectStep[];
  compilerPath: string;
  workspaceFolderPath: string;
  // Bounds the whole run; null runs it without a bound.
  timeout: ChildProcessTimeout | null;
  report: DirectStepReporter;
}): Promise<Map<string, DirectStepEnd>> =>
{
  const ends = new Map<string, DirectStepEnd>();
  const running = new Map<string, Promise<void>>();
  const budgetMegabytes = getMemoryBudgetMegabytes();
  const startedMs = performance.now();
  let reservedMegabytes = 0;
  let isInterrupted = false;
  let waiting = [...params.steps];

  const markInterrupted = (): void =>
  {
    isInterrupted = true;
  };

  const start = (step: DirectStep, timeout: ChildProcessTimeout | null): void =>
  {
    reservedMegabytes += step.reservedMegabytes;
    running.set(
      step.id,
      runStep({ ...params, step: step, timeout: timeout }).then((end) =>
      {
        // A SIGINT ends the step however it answers, so its end says nothing about the crate.
        ends.set(step.id, isInterrupted ? { kind: 'stopped', by: 'interrupt' } : end);
        reservedMegabytes -= step.reservedMegabytes;
        running.delete(step.id);
      }),
    );
  };

  process.on('SIGINT', markInterrupted);

  try
  {
    while (waiting.length > 0 || running.size > 0)
    {
      const stillWaiting: DirectStep[] = [];

      for (const step of waiting)
      {
        const neededEnds = step.neededStepIds.map((id) => ends.get(id));
        const timeout = shortenTimeout(params.timeout, startedMs);

        if (isInterrupted)
        {
          ends.set(step.id, { kind: 'stopped', by: 'interrupt' });
        }
        else if (timeout !== null && timeout.afterMs <= 0)
        {
          ends.set(step.id, { kind: 'stopped', by: 'timeout' });
        }
        else if (neededEnds.some((end) => end !== undefined && end.kind !== 'succeeded'))
        {
          ends.set(step.id, { kind: 'skipped' });
        }
        else if (
          neededEnds.every((end) => end !== undefined)
          && running.size < availableParallelism()
          && (running.size === 0 || reservedMegabytes + step.reservedMegabytes <= budgetMegabytes)
        )
        {
          start(step, timeout);
        }
        else
        {
          stillWaiting.push(step);
        }
      }

      if (stillWaiting.length > 0 && running.size === 0 && stillWaiting.length === waiting.length)
      {
        throw new Error(`The step ${stillWaiting[0]?.id} of the direct check needs a step no plan holds.`);
      }

      waiting = stillWaiting;

      if (running.size > 0)
      {
        await Promise.race(running.values());
      }
    }
  }
  finally
  {
    process.removeListener('SIGINT', markInterrupted);
  }

  return ends;
};
