import type { ChildProcessOutcome, ChildProcessTimeout } from '@rattlebell/child-process/child-process';

import type { PasswdEntry } from './passwd-entry.ts';

import { runChildProcess } from '@rattlebell/child-process/child-process';

// The unprivileged user that runs every command of bell, so no process of a build reaches the environment of the
// runner, which alone holds the credentials of the task.
export type CheckerUser = PasswdEntry & {
  name: string;
};

export type CheckerHomePaths = {
  projectFolderPath: string;
  temporaryFolderPath: string;
  rattlebellHomePath: string;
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
    projectFolderPath: `${home}/project`,
    temporaryFolderPath: `${home}/tmp`,
    rattlebellHomePath: `${home}/.rattlebell`,
  };
};

// An allowlist, so no variable of the runner, such as one of AWS or ECS, reaches the user.
const buildCheckerUserEnv = (params: {
  user: CheckerUser;
  pathVariable: string;
  registryUrl: string | null;
}): Record<string, string> =>
{
  const paths = buildCheckerHomePaths(params.user.home);
  const env: Record<string, string> = {
    PATH: params.pathVariable,
    HOME: params.user.home,
    USER: params.user.name,
    TMPDIR: paths.temporaryFolderPath,
    LANG: 'C.UTF-8',
    RATTLEBELL_HOME: paths.rattlebellHomePath,
  };

  if (params.registryUrl !== null)
  {
    env['RATTLEBELL_REGISTRY'] = params.registryUrl;
  }

  return env;
};

export const runAsCheckerUser = async (params: {
  user: CheckerUser;
  // The PATH of the runner, which finds bell.
  pathVariable: string;
  command: string[];
  folderPath: string;
  registryUrl: string | null;
  timeout: ChildProcessTimeout;
  onStderrLine: (line: string) => void;
}): Promise<CheckerCommandRun> =>
{
  const stdoutLines: string[] = [];
  let stdoutBytes = 0;

  const end = await runChildProcess({
    command: params.command,
    folderPath: params.folderPath,
    env: buildCheckerUserEnv({ user: params.user, pathVariable: params.pathVariable, registryUrl: params.registryUrl }),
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

// One signal to every process of the user, the daemonized Bazel server among them: run as that user, kill -1 reaches
// only the processes of its UID, atomically against a fork. kill answers ESRCH when no process is left, which is no
// fault, so the script exits 0 once kill ran.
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
