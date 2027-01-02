import type { ChildProcessTimeout } from '@rattlebell/child-process/child-process';

import type { CheckerCommandRun, CheckerUser } from '../src/checker/user.ts';

import assert from 'node:assert/strict';

import { buildCheckerHomePaths, runAsCheckerUser } from '../src/checker/user.ts';

export const CHECKER_BUNDLE_PATH = '/opt/rattlebell/checker.mjs';
export const PYTHON_PATH = '/usr/bin/python3';

// The home in the Dockerfile. A proved program can hold the full paths of its sources below this work folder.
export const checkerWorkFolderPath = buildCheckerHomePaths('/home/checker').workFolderPath;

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

// Of the folder and all below it on its file system, each path whose content or mode the user can change. In a folder
// that is none of them, the user can neither rename nor remove what stands there.
export const findChangeablePaths = async (user: CheckerUser, folderPath: string): Promise<string[]> =>
{
  // Every link has the mode 0777, and find would not exit 0 at a folder the user cannot read.
  const paths = await loadCommandLines(user, [
    '/usr/bin/find',
    folderPath,
    '-xdev',
    ...['!', '-type', 'l', '(', '-writable', '-o', '-uid', String(user.uid), ')', '-print'],
    ...['-o', '-type', 'd', '!', '-readable', '-prune'],
  ]);

  return paths.toSorted();
};
