import type { ChildProcessTimeout } from '@rattlebell/child-process/child-process';

import type { CheckerCommandRun, CheckerUser } from '../src/checker/user.ts';

import assert from 'node:assert/strict';

import { runAsCheckerUser } from '../src/checker/user.ts';

type ImageCommandRun = CheckerCommandRun & {
  stderrLines: string[];
};

export const runImageCommand = async (params: {
  user: CheckerUser;
  command: string[];
  timeout?: ChildProcessTimeout;
}): Promise<ImageCommandRun> =>
{
  const stderrLines: string[] = [];
  const run = await runAsCheckerUser({
    user: params.user,
    pathVariable: '/usr/bin:/bin',
    command: params.command,
    timeout: params.timeout ?? { afterMs: 60_000, graceMs: 1000 },
    onStderrLine: (line) =>
    {
      stderrLines.push(line);
    },
  });

  return { ...run, stderrLines: stderrLines };
};

// The lines of a command that ended well and wrote none to stderr.
export const loadCommandLines = async (user: CheckerUser, command: string[]): Promise<string[]> =>
{
  const run = await runImageCommand({ user: user, command: command });

  assert.deepEqual({ end: run.end, stderrLines: run.stderrLines }, {
    end: { kind: 'exited', exitCode: 0 },
    stderrLines: [],
  });
  assert.ok(run.stdoutLines !== null);

  return run.stdoutLines;
};
