import type { ChildProcessEnd, ChildProcessOutcome } from './child-process.ts';

import { spawn } from 'node:child_process';
import { constants } from 'node:os';

import { attemptChildStart, forwardProcessSignals } from './child-process.ts';

// How a child without a timeout ended.
export type UnboundedProcessEnd = Exclude<ChildProcessEnd, { kind: 'timed-out'; }>;

export type UnboundedProcessOutcome = Exclude<ChildProcessOutcome, { kind: 'timed-out'; }>;

const SIGNAL_EXIT_STATUS_BASE = 128;

// The signals that ask a program to end, which it may answer in its own time.
export const endingSignals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];

const isSignalName = (text: string): text is NodeJS.Signals =>
{
  return Object.hasOwn(constants.signals, text);
};

// The status a shell names the end by: the exit code, or 128 plus the number of the signal.
export const processEndToExitStatus = (end: UnboundedProcessEnd): number =>
{
  if (end.kind === 'exited')
  {
    return end.exitCode;
  }

  if (!isSignalName(end.signal))
  {
    throw new Error(`The system knows no signal ${end.signal}.`);
  }

  return SIGNAL_EXIT_STATUS_BASE + constants.signals[end.signal];
};

// Runs the child on the stdin, stdout, and stderr of this process and in its process group, so the child holds the
// terminal as if the person had started it. This process stays until the child ended, whatever signal comes.
export const runForegroundProcess = (params: {
  command: string[];
  folderPath: string;
  env: Record<string, string>;
  // Those the whole group gets without this process, so the child has them already. It passes every other one on.
  sharedSignals: NodeJS.Signals[];
}): Promise<UnboundedProcessOutcome> =>
{
  const [executablePath, ...childArguments] = params.command;

  if (executablePath === undefined)
  {
    throw new Error('A child process holds no command.');
  }

  return new Promise((resolve) =>
  {
    const start = attemptChildStart(() =>
    {
      return spawn(executablePath, childArguments, {
        cwd: params.folderPath,
        env: params.env,
        shell: false,
        stdio: 'inherit',
      });
    });

    if (!start.success)
    {
      resolve({ kind: 'not-started', errorCode: start.errorCode });

      return;
    }

    const child = start.child;

    const stopForwardingSignals = forwardProcessSignals(endingSignals, (signal) =>
    {
      if (!params.sharedSignals.includes(signal))
      {
        child.kill(signal);
      }
    });

    child.on('error', (error: NodeJS.ErrnoException) =>
    {
      // An error of a child that runs, such as a signal it may not get, is not its end.
      if (child.pid === undefined)
      {
        stopForwardingSignals();
        resolve({ kind: 'not-started', errorCode: error.code ?? error.message });
      }
    });

    child.on('exit', (exitCode, signal) =>
    {
      stopForwardingSignals();

      if (exitCode !== null)
      {
        resolve({ kind: 'exited', exitCode: exitCode });
      }
      else if (signal !== null)
      {
        resolve({ kind: 'killed', signal: signal });
      }
      else
      {
        throw new Error('The child process exited with neither an exit code nor a signal.');
      }
    });
  });
};
