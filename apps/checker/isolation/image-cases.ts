import type { CheckerUser } from '../src/checker/user.ts';

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chown, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as waitFor } from 'node:timers/promises';
import { promisify } from 'node:util';

import { attemptSystemCall } from '@rattlebell/contract/system-call';

import { buildCheckerHomePaths, endCheckerUserProcesses } from '../src/checker/user.ts';
import { CRATE_TAKER_PATH } from '../src/prove-package.ts';
import { buildReportedProgram, runSpecCheck } from '../src/run-platform-check.fixtures.ts';
import { getReadyFolderPath, prepareSpecToolchain } from '../src/spec-toolchain.fixtures.ts';
import { TOOLCHAINS_FOLDER_PATH } from '../src/toolchain-folder.ts';
import { entryCases } from './entry-cases.ts';
import {
  CHECKER_BUNDLE_PATH,
  checkerWorkFolderPath,
  findChangeablePaths,
  loadCommandLines,
  runImageCommand,
} from './image-commands.ts';
import { networkCases } from './network-cases.ts';

const PROCESSES_GONE_POLL_COUNT = 50;
const PROCESSES_GONE_POLL_INTERVAL_MS = 100;

const runCommand = promisify(execFile);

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

const holdWorkFolder = async (user: CheckerUser): Promise<void> =>
{
  assert.deepEqual(await loadCommandLines(user, ['/usr/bin/pwd', '-P']), [checkerWorkFolderPath]);
};

// Python ignores two signals, and what it starts goes on to ignore them unless it resets them.
const holdNoIgnoredSignal = async (user: CheckerUser): Promise<void> =>
{
  const statusLines = await loadCommandLines(user, ['/bin/cat', '/proc/self/status']);

  assert.deepEqual(getStatusValues(statusLines, 'SigIgn'), ['0000000000000000']);
};

const holdEnvironmentOfRoot = async (user: CheckerUser): Promise<void> =>
{
  // The control: the user reads its own environment this way, so the refusal below is the boundary and nothing else.
  await loadCommandLines(user, ['/bin/cat', '/proc/self/environ']);

  for (const processId of [1, process.pid])
  {
    const run = await runImageCommand({ user: user, command: ['/bin/cat', `/proc/${processId}/environ`] });

    assert.deepEqual(run, {
      end: { kind: 'exited', exitCode: 1 },
      stdoutLines: [],
      stderrLines: [`cat: /proc/${processId}/environ: Permission denied`],
    });
  }
};

const holdProcessesEnd = async (user: CheckerUser): Promise<void> =>
{
  const run = await runImageCommand({
    user: user,
    command: ['/bin/sh', '-c', 'setsid sleep 61 & sleep 62'],
    timeout: { afterMs: 500, graceMs: 100 },
  });

  assert.equal(run.end.kind, 'timed-out');
  assert.deepEqual(await listCommandLines(user.uid), ['sleep 61']);

  const stderrLines: string[] = [];
  const end = await endCheckerUserProcesses(user, (line) =>
  {
    stderrLines.push(line);
  });

  assert.deepEqual({ end: end, stderrLines: stderrLines }, { end: { kind: 'exited', exitCode: 0 }, stderrLines: [] });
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
  // The runner makes the folder of a toolchain as root at run time, so the image alone does not hold it for the search.
  const toolchainFolderPath = getReadyFolderPath(await prepareSpecToolchain(TOOLCHAINS_FOLDER_PATH));
  const ownedFilePath = join(toolchainFolderPath, 'owned-by-checker');

  try
  {
    await loadCommandLines(user, [
      '/bin/cat',
      join(toolchainFolderPath, 'VERSION'),
      CHECKER_BUNDLE_PATH,
      CRATE_TAKER_PATH,
    ]);

    // The owner of a file can give itself the write bit, so the search has to name this one too.
    await writeFile(ownedFilePath, '', { mode: 0o444 });
    await chown(ownedFilePath, user.uid, user.gid);

    const { temporaryFolderPath, workFolderPath } = buildCheckerHomePaths(user.home);

    // The home itself is none of them, so the user can replace nothing that the runner puts there.
    assert.deepEqual(
      await findChangeablePaths(user, '/'),
      [ownedFilePath, temporaryFolderPath, workFolderPath, '/run/lock', '/tmp', '/var/tmp'].toSorted(),
    );
  }
  finally
  {
    await rm(toolchainFolderPath, { recursive: true });
  }
};

const holdProverDrop = async (user: CheckerUser): Promise<void> =>
{
  const run = await runSpecCheck({
    processes: { kind: 'of-the-image', user: user },
    outputFields: {
      programs: [buildReportedProgram('migrate', 'a tool'), buildReportedProgram('serve', 'a server')],
    },
    programTexts: { migrate: 'a tool', serve: 'a server' },
    // One program now belongs to another owner, so the runner must save the other one alone.
    onProcessesEnd: (programsFolderPath) => chown(join(programsFolderPath, 'migrate'), 0, 0),
  });

  assert.deepEqual({ uid: run.prover?.uid, gid: run.prover?.gid }, { uid: user.uid, gid: user.gid });
  assert.deepEqual(run.savedObjects.map((object) => object.path), ['programs/serve', 'result.json']);
  assert.deepEqual(run.savedDocuments.map((document) => document.unsavedPrograms), [['migrate']]);
};

// What the built image promises, each case run as root in it through the code of the checker. A name goes into the
// recipe, so a case that promises something else takes a new one.
export const imageCases: Record<string, (user: CheckerUser) => Promise<void>> = {
  'checker-has-its-own-ids-and-no-other-group': holdOwnIds,
  'checker-uses-the-work-folder-of-the-recipe': holdWorkFolder,
  'checker-cannot-read-the-environment-of-root': holdEnvironmentOfRoot,
  'no-process-of-checker-outlives-its-end': holdProcessesEnd,
  'image-holds-no-setuid-or-setgid-binary': holdNoSetuidBinary,
  'checker-can-change-neither-what-root-runs-nor-its-home': holdRootFilesUnchangeable,
  'runner-drops-the-prover-and-takes-files-of-checker-alone': holdProverDrop,
  'prover-starts-with-no-signal-ignored': holdNoIgnoredSignal,
  ...entryCases,
  ...networkCases,
};
