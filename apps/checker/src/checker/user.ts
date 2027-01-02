import type { ChildProcessOutcome, ChildProcessTimeout } from '@rattlebell/child-process/child-process';
import type { Result } from '@rattlebell/contract/errors';

import type { PasswdEntry } from '../passwd-entry.ts';

import { chown, lstat, mkdir, readFile, rm } from 'node:fs/promises';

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

// The home and all in it belong to root, but for the work folder and the temporary folder, so the user reads what the
// runner puts there and can neither change nor replace it.
export type CheckerHomePaths = {
  tarballsFolderPath: string;
  // The packed files of the artifact entries a proof takes, in one folder per crate.
  entriesFolderPath: string;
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

// The write bits of the group and of others.
const SHARED_WRITE_MODE = 0o022;

// Whether the home is a folder of the user this program runs as, which alone can write to it. A link is none.
export const isHomeOfRunner = async (home: string): Promise<boolean> =>
{
  const stats = await attemptSystemCall(() => lstat(home));

  return stats.success
    && stats.value.isDirectory()
    && stats.value.uid === process.getuid?.()
    && (stats.value.mode & SHARED_WRITE_MODE) === 0;
};

type CheckerUserFault = 'passwd-unreadable' | 'not-found' | 'root' | 'home-unprotected';

// A checker user of uid 0 would run every proof as root, beside the credentials of the task. The home is that of the
// image, and one that builds on the image of this repository could bring another.
export const findCheckerUser = async (): Promise<Result<CheckerUser, CheckerUserFault>> =>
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

  if (!await isHomeOfRunner(entry.home))
  {
    return { success: false, error: 'home-unprotected' };
  }

  return { success: true, value: { ...entry, name: CHECKER_USER_NAME, startCommand: [START_PROGRAM_PATH] } };
};

export const buildCheckerHomePaths = (home: string): CheckerHomePaths =>
{
  return {
    tarballsFolderPath: `${home}/tarballs`,
    entriesFolderPath: `${home}/entries`,
    jobFilePath: `${home}/job.json`,
    workFolderPath: `${home}/work`,
    temporaryFolderPath: `${home}/tmp`,
  };
};

// The two folders the user writes to, empty and its own. Only while no process of the user lives, since root removes here
// what that user could swap for a link meanwhile. A link an earlier process left, in a folder or in its place, goes
// itself: rm follows none, and a folder is made anew and never emptied through a link.
export const createCheckerFoldersAnew = async (user: CheckerUser): Promise<Result<null, string>> =>
{
  const paths = buildCheckerHomePaths(user.home);
  const created = await attemptSystemCall(async () =>
  {
    for (const folderPath of [paths.workFolderPath, paths.temporaryFolderPath])
    {
      await rm(folderPath, { recursive: true, force: true });
      await mkdir(folderPath);
      await chown(folderPath, user.uid, user.gid);
    }
  });

  return created.success
    ? { success: true, value: null }
    : { success: false, error: `the folders of the checker user could not be made anew: ${created.error.code}` };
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
