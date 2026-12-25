import type { ChildProcessEnd } from '@rattlebell/child-process/child-process';

// The code Bazel exits with after an interrupt.
export const BAZEL_INTERRUPTED_EXIT_CODE = 8;

// 128 plus SIGINT.
const INTERRUPT_DEATH_EXIT_CODE = 130;

// A shell, a container, and Bazel answer 128 plus the number of the signal that ended a program.
export const isSignalDeathExitCode = (exitCode: number): boolean =>
{
  return exitCode >= 128;
};

// A timeout, an interrupt, and a death by a signal come from outside the run, which another one would meet again. For a
// program other than Bazel, such as the trial.
export const hasEndedByItself = (end: ChildProcessEnd): boolean =>
{
  return end.kind === 'exited' && !isSignalDeathExitCode(end.exitCode);
};

// The same for Bazel, which answers an interrupt with a code of its own.
export const hasBazelEndedByItself = (end: ChildProcessEnd): boolean =>
{
  return end.kind === 'exited' && end.exitCode !== BAZEL_INTERRUPTED_EXIT_CODE && hasEndedByItself(end);
};

// Whether the person stopped a program other than Bazel, as with Ctrl-C.
export const isInterrupted = (end: ChildProcessEnd): boolean =>
{
  switch (end.kind)
  {
    case 'exited':
      return end.exitCode === INTERRUPT_DEATH_EXIT_CODE;
    case 'killed':
      return end.signal === 'SIGINT';
    case 'timed-out':
      return false;
  }
};
