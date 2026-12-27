import type { ChildProcessTimeout } from '@rattlebell/child-process/child-process';

import type { CheckerCommandRun, CheckerUser } from '../src/checker/user.ts';

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chown, readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as waitFor } from 'node:timers/promises';
import { promisify } from 'node:util';

import { removeTemporaryFolders } from '@rattlebell/archive/archive.fixtures';
import { attemptSystemCall } from '@rattlebell/contract/system-call';

import { endCheckerUserProcesses, runAsCheckerUser } from '../src/checker/user.ts';
import { buildReportedProgram, runSpecCheck } from '../src/run-platform-check.fixtures.ts';
import { getReadyFolderPath, prepareSpecToolchain } from '../src/spec-toolchain.fixtures.ts';
import { TOOLCHAINS_FOLDER_PATH } from '../src/toolchain-folder.ts';

const CHECKER_BUNDLE_PATH = '/opt/rattlebell/checker.mjs';

const PROCESSES_GONE_POLL_COUNT = 50;
const PROCESSES_GONE_POLL_INTERVAL_MS = 100;

const runCommand = promisify(execFile);

type ImageCommandRun = CheckerCommandRun & {
  stderrLines: string[];
};

const runImageCommand = async (
  user: CheckerUser,
  command: string[],
  timeout: ChildProcessTimeout = { afterMs: 60_000, graceMs: 1000 },
): Promise<ImageCommandRun> =>
{
  const stderrLines: string[] = [];
  const run = await runAsCheckerUser({
    user: user,
    pathVariable: '/usr/bin:/bin',
    command: command,
    timeout: timeout,
    onStderrLine: (line) =>
    {
      stderrLines.push(line);
    },
  });

  return { ...run, stderrLines: stderrLines };
};

// The lines of a command that ended well and wrote none to stderr.
const loadCommandLines = async (user: CheckerUser, command: string[]): Promise<string[]> =>
{
  const run = await runImageCommand(user, command);

  assert.deepEqual({ end: run.end, stderrLines: run.stderrLines }, {
    end: { kind: 'exited', exitCode: 0 },
    stderrLines: [],
  });
  assert.ok(run.stdoutLines !== null);

  return run.stdoutLines;
};

// A field of /proc/<process id>/status, whose line is its name, a colon, and its values between blanks.
const getStatusValues = (statusLines: string[], fieldName: string): string[] =>
{
  const line = statusLines.find((entry) => entry.startsWith(`${fieldName}:`));

  assert.ok(line !== undefined);

  return line.slice(fieldName.length + 1).split(/\s+/u).filter((value) => value !== '');
};

// The command lines of the processes the user owns, without one that ended and nothing has reaped yet.
const listCommandLines = async (uid: number): Promise<string[]> =>
{
  const processIds = (await readdir('/proc')).filter((name) => /^\d+$/u.test(name));
  const commandLines = await Promise.all(processIds.map(async (processId) =>
  {
    // A process may end between the two calls.
    const read = await attemptSystemCall(async () =>
    {
      const owner = await stat(`/proc/${processId}`);

      return owner.uid === uid ? await readFile(`/proc/${processId}/cmdline`, 'utf8') : '';
    });

    return read.success ? read.value.replaceAll('\0', ' ').trim() : '';
  }));

  return commandLines.filter((commandLine) => commandLine !== '');
};

// A process that got its signal may take a moment to end. Answers the command lines of what lives on after the bound.
const waitForProcessesGone = async (uid: number): Promise<string[]> =>
{
  for (let i = 0; i < PROCESSES_GONE_POLL_COUNT && (await listCommandLines(uid)).length > 0; i += 1)
  {
    await waitFor(PROCESSES_GONE_POLL_INTERVAL_MS);
  }

  return listCommandLines(uid);
};

const holdOwnIds = async (user: CheckerUser): Promise<void> =>
{
  const statusLines = await loadCommandLines(user, ['/bin/cat', '/proc/self/status']);
  const uid = String(user.uid);
  const gid = String(user.gid);

  // Real, effective, saved, and of the file system.
  assert.deepEqual(getStatusValues(statusLines, 'Uid'), [uid, uid, uid, uid]);
  assert.deepEqual(getStatusValues(statusLines, 'Gid'), [gid, gid, gid, gid]);
  assert.deepEqual(getStatusValues(statusLines, 'Groups'), []);
};

const holdEnvironmentOfRoot = async (user: CheckerUser): Promise<void> =>
{
  const [ownEnvironment = ''] = await loadCommandLines(user, ['/bin/cat', '/proc/self/environ']);
  const ownNames = ownEnvironment.split('\0').filter((entry) => entry !== '').map((entry) => entry.split('=')[0]);

  assert.deepEqual(ownNames.toSorted(), ['HOME', 'LANG', 'PATH', 'TMPDIR', 'USER']);

  for (const processId of [1, process.pid])
  {
    const run = await runImageCommand(user, ['/bin/cat', `/proc/${processId}/environ`]);

    assert.deepEqual(run, {
      end: { kind: 'exited', exitCode: 1 },
      stdoutLines: [],
      stderrLines: [`cat: /proc/${processId}/environ: Permission denied`],
    });
  }
};

const holdProcessesEnd = async (user: CheckerUser): Promise<void> =>
{
  const run = await runImageCommand(user, ['/bin/sh', '-c', 'setsid sleep 61 & sleep 62'], {
    afterMs: 500,
    graceMs: 100,
  });

  assert.equal(run.end.kind, 'timed-out');
  assert.deepEqual(await listCommandLines(user.uid), ['sleep 61']);
  assert.deepEqual(await endCheckerUserProcesses(user), { kind: 'exited', exitCode: 0 });
  assert.deepEqual(await waitForProcessesGone(user.uid), []);
};

const holdNoSetuidBinary = async (): Promise<void> =>
{
  // Rejects where find does not exit 0.
  const found = await runCommand('/usr/bin/find', ['/', '-xdev', '-type', 'f', '-perm', '/06000']);

  assert.deepEqual({ stdout: found.stdout, stderr: found.stderr }, { stdout: '', stderr: '' });
};

const holdRootFilesUnchangeable = async (user: CheckerUser): Promise<void> =>
{
  const toolchainFolderPath = getReadyFolderPath(await prepareSpecToolchain(TOOLCHAINS_FOLDER_PATH));

  try
  {
    const [versionLine] = await loadCommandLines(user, [
      '/bin/cat',
      join(toolchainFolderPath, 'VERSION'),
      CHECKER_BUNDLE_PATH,
    ]);

    assert.equal(versionLine, 'version 0.1.0-preview.3');

    // Every link has the mode 0777, and find would not exit 0 at a folder the user cannot read.
    const writablePaths = await loadCommandLines(user, [
      '/usr/bin/find',
      '/',
      '-xdev',
      ...['-path', user.home, '-prune'],
      ...['-o', '!', '-type', 'l', '-writable', '-print'],
      ...['-o', '-type', 'd', '!', '-readable', '-prune'],
    ]);

    assert.deepEqual(writablePaths.toSorted(), ['/run/lock', '/tmp', '/var/tmp']);
  }
  finally
  {
    await rm(toolchainFolderPath, { recursive: true });
  }
};

const holdProverDrop = async (user: CheckerUser): Promise<void> =>
{
  try
  {
    const run = await runSpecCheck({
      proverUser: { uid: user.uid, gid: user.gid },
      outputFields: {
        programs: [buildReportedProgram('migrate', 'a tool'), buildReportedProgram('serve', 'a server')],
      },
      programTexts: { migrate: 'a tool', serve: 'a server' },
      onProcessesEnd: (programsFolderPath) => chown(join(programsFolderPath, 'migrate'), 0, 0),
    });

    assert.deepEqual({ uid: run.prover?.uid, gid: run.prover?.gid }, { uid: user.uid, gid: user.gid });
    assert.deepEqual(run.savedPrograms.map((program) => program.name), ['serve']);
    assert.deepEqual(run.savedDocuments.map((document) => document.unsavedPrograms), [['migrate']]);
  }
  finally
  {
    await removeTemporaryFolders();
  }
};

// What the built image promises, each case run as root in it through the code of the checker. A name goes into the
// recipe, so a case that promises something else takes a new one.
export const imageCases: Record<string, (user: CheckerUser) => Promise<void>> = {
  'checker-has-its-own-ids-and-no-other-group': holdOwnIds,
  'checker-cannot-read-the-environment-of-root': holdEnvironmentOfRoot,
  'no-process-of-checker-outlives-its-end': holdProcessesEnd,
  'image-holds-no-setuid-or-setgid-binary': holdNoSetuidBinary,
  'checker-can-change-nothing-root-runs': holdRootFilesUnchangeable,
  'runner-drops-the-prover-and-takes-files-of-checker-alone': holdProverDrop,
};
