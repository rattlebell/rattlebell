import type { ChildProcessOutcome, ChildProcessTimeout } from '@rattlebell/child-process/child-process';

import type { PasswdEntry } from '../passwd-entry.ts';

import { runChildProcess } from '@rattlebell/child-process/child-process';

// The unprivileged user that runs the prover process and all it starts, so nothing that reads a package reaches the
// environment of the runner, which alone holds the credentials of the task.
export type CheckerUser = PasswdEntry & {
  name: string;
};

export type CheckerHomePaths = {
  tarballsFolderPath: string;
  jobFilePath: string;
  workFolderPath: string;
  temporaryFolderPath: string;
};

export type CheckerCommandRun = {
  end: ChildProcessOutcome;
  // null once stdout passed STDOUT_MAX_BYTES, which makes the output unreadable.
  stdoutLines: string[] | null;
};

const STDOUT_MAX_BYTES = 16 * 1024 * 1024;

// The end of the processes runs whatever the deadline left, and bash with one builtin needs no more.
const PROCESSES_END_TIMEOUT: ChildProcessTimeout = { afterMs: 10_000, graceMs: 2000 };

export const buildCheckerHomePaths = (home: string): CheckerHomePaths =>
{
  return {
    tarballsFolderPath: `${home}/tarballs`,
    jobFilePath: `${home}/job.json`,
    workFolderPath: `${home}/work`,
    temporaryFolderPath: `${home}/tmp`,
  };
};

// Started by root, the command keeps none of the groups of root beside the gid of the user.
export const runAsCheckerUser = async (params: {
  user: CheckerUser;
  pathVariable: string;
  command: string[];
  timeout: ChildProcessTimeout;
  onStderrLine: (line: string) => void;
}): Promise<CheckerCommandRun> =>
{
  const paths = buildCheckerHomePaths(params.user.home);
  const stdoutLines: string[] = [];
  let stdoutBytes = 0;

  const end = await runChildProcess({
    command: params.command,
    folderPath: paths.workFolderPath,
    // An allowlist, so no variable of the runner, such as one of AWS or ECS, reaches the user.
    env: {
      PATH: params.pathVariable,
      HOME: params.user.home,
      USER: params.user.name,
      TMPDIR: paths.temporaryFolderPath,
      LANG: 'C.UTF-8',
    },
    onLine: (stream, line) =>
    {
      if (stream === 'stderr')
      {
        params.onStderrLine(line);

        return;
      }

      stdoutBytes += Buffer.byteLength(line) + 1;

      if (stdoutBytes <= STDOUT_MAX_BYTES)
      {
        stdoutLines.push(line);
      }
    },
    timeout: params.timeout,
    user: { uid: params.user.uid, gid: params.user.gid },
  });

  return { end: end, stdoutLines: stdoutBytes <= STDOUT_MAX_BYTES ? stdoutLines : null };
};

// One signal to every process of the user, one that left the group of the prover process among them: run as that user,
// kill -1 reaches only the processes of its UID, atomically against a fork. kill answers ESRCH when no process is left,
// which is no fault, so the script exits 0 once kill ran.
export const endCheckerUserProcesses = (user: CheckerUser): Promise<ChildProcessOutcome> =>
{
  if (user.uid === 0)
  {
    throw new Error('The checker user is root, whose processes the runner never signals.');
  }

  return runChildProcess({
    command: ['/bin/bash', '-c', 'kill -KILL -1 2>/dev/null; exit 0'],
    folderPath: user.home,
    env: {},
    onLine: () =>
    {
      // The script writes no line.
    },
    timeout: PROCESSES_END_TIMEOUT,
    user: { uid: user.uid, gid: user.gid },
  });
};
