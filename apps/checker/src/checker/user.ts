import type { ChildProcessOutcome, ChildProcessTimeout } from '@rattlebell/child-process/child-process';
import type { Result } from '@rattlebell/contract/errors';

import type { PasswdEntry } from '../passwd-entry.ts';

import { chown, mkdir, readFile, rm } from 'node:fs/promises';

import { runChildProcess } from '@rattlebell/child-process/child-process';
import { cutText } from '@rattlebell/contract/cut-text';
import { attemptSystemCall } from '@rattlebell/contract/system-call';

import { findPasswdEntry } from '../passwd-entry.ts';

// The unprivileged user that runs the prover process and all it starts, so nothing that reads a package reaches the
// environment of the runner, which alone holds the credentials of the task.
export type CheckerUser = PasswdEntry & {
  name: string;
  // What starts a command as that user, with the uid, the gid, and the command after it.
  startCommand: [string, ...string[]];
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

export const CHECKER_USER_NAME = 'checker';

const PASSWD_PATH = '/etc/passwd';
// The image holds start-confined.py here, which takes the network from a command before it sets the user.
const START_PROGRAM_PATH = '/opt/rattlebell/start-confined.py';
const STDOUT_MAX_BYTES = 16 * 1024 * 1024;
// Each line of stderr goes to the log of the run, which costs by the byte.
const STDERR_MAX_BYTES = 4 * 1024 * 1024;
const STDERR_LINE_MAX_LENGTH = 16 * 1024;

// The end of the processes runs whatever the deadline left, and bash with one builtin needs no more.
const PROCESSES_END_TIMEOUT: ChildProcessTimeout = { afterMs: 10_000, graceMs: 2000 };

// A checker user of uid 0 would run every proof as root, beside the credentials of the task.
export const findCheckerUser = async (): Promise<Result<CheckerUser, 'passwd-unreadable' | 'not-found' | 'root'>> =>
{
  const passwdText = await attemptSystemCall(() => readFile(PASSWD_PATH, 'utf8'));

  if (!passwdText.success)
  {
    return { success: false, error: 'passwd-unreadable' };
  }

  const entry = findPasswdEntry(passwdText.value, CHECKER_USER_NAME);

  if (entry === null)
  {
    return { success: false, error: 'not-found' };
  }

  if (entry.uid === 0)
  {
    return { success: false, error: 'root' };
  }

  return { success: true, value: { ...entry, name: CHECKER_USER_NAME, startCommand: [START_PROGRAM_PATH] } };
};

export const buildCheckerHomePaths = (home: string): CheckerHomePaths =>
{
  return {
    tarballsFolderPath: `${home}/tarballs`,
    jobFilePath: `${home}/job.json`,
    workFolderPath: `${home}/work`,
    temporaryFolderPath: `${home}/tmp`,
  };
};

const createCheckerFolder = async (user: CheckerUser, folderPath: string): Promise<void> =>
{
  await mkdir(folderPath);
  await chown(folderPath, user.uid, user.gid);
};

// The two folders of its home the user writes to, which belong to it. Throws an error of the system.
export const createCheckerFolders = async (user: CheckerUser): Promise<void> =>
{
  const paths = buildCheckerHomePaths(user.home);

  for (const folderPath of [paths.workFolderPath, paths.temporaryFolderPath])
  {
    await createCheckerFolder(user, folderPath);
  }
};

// Only once every process of the user is dead, since root removes here what that user could swap for a link meanwhile.
// The folder is made anew and not emptied, because the user could have left a link to another folder in its place.
export const clearCheckerTemporaryFolder = async (user: CheckerUser): Promise<Result<null, string>> =>
{
  const { temporaryFolderPath } = buildCheckerHomePaths(user.home);
  const cleared = await attemptSystemCall(async () =>
  {
    await rm(temporaryFolderPath, { recursive: true, force: true });
    await createCheckerFolder(user, temporaryFolderPath);
  });

  return cleared.success
    ? { success: true, value: null }
    : {
      success: false,
      error: `the temporary folder of the checker user could not be cleared: ${cleared.error.code}`,
    };
};

// Every process of the user starts by this command. One that started another way could have the network, and a process a
// package left alive could take it over, since both have one uid.
const buildStartCommand = (user: CheckerUser, command: string[]): string[] =>
{
  return [...user.startCommand, String(user.uid), String(user.gid), ...command];
};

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
  const exceededStreams = new Set<'stdout' | 'stderr'>();

  const end = await runChildProcess({
    command: buildStartCommand(params.user, params.command),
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
        params.onStderrLine(cutText(line, STDERR_LINE_MAX_LENGTH));

        return;
      }

      stdoutLines.push(line);
    },
    outputBound: {
      maxBytes: { stdout: STDOUT_MAX_BYTES, stderr: STDERR_MAX_BYTES },
      onExceeded: (stream) =>
      {
        exceededStreams.add(stream);
      },
    },
    timeout: params.timeout,
  });

  if (exceededStreams.has('stderr'))
  {
    params.onStderrLine(`the log leaves out what the command wrote to stderr after ${STDERR_MAX_BYTES} bytes`);
  }

  return { end: end, stdoutLines: exceededStreams.has('stdout') ? null : stdoutLines };
};

// One signal to every process of the user, one that left the group of the prover process among them: run as that user,
// kill -1 reaches only the processes of its UID, atomically against a fork. kill answers ESRCH when no process is left,
// which is no fault, so the script exits 0 once kill ran.
export const endCheckerUserProcesses = (
  user: CheckerUser,
  onStderrLine: (line: string) => void,
): Promise<ChildProcessOutcome> =>
{
  if (user.uid === process.getuid?.())
  {
    throw new Error('The checker user is the user of the runner, whose processes the runner never ends.');
  }

  return runChildProcess({
    command: buildStartCommand(user, ['/bin/bash', '-c', 'kill -KILL -1 2>/dev/null; exit 0']),
    folderPath: user.home,
    env: {},
    // The script writes no line, so a line is one of the start program, which says why the script did not start.
    onLine: (_stream, line) =>
    {
      onStderrLine(line);
    },
    timeout: PROCESSES_END_TIMEOUT,
  });
};
