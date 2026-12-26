import type { CheckerCommandRun, CheckerUser } from './checker-user.ts';

import { chown, mkdir, readdir, readFile, stat } from 'node:fs/promises';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { attemptSystemCall } from '@rattlebell/contract/system-call';
import { describe, expect, it, vi } from 'vitest';

import { buildCheckerHomePaths, endCheckerUserProcesses, runAsCheckerUser } from './checker-user.ts';

const isRoot = process.getuid?.() === 0;

// Ids no account of a machine has, so the user owns no process but those of the spec.
const SPEC_UID = 54_321;
const SPEC_GID = 54_322;

const buildSpecUser = async (): Promise<CheckerUser> =>
{
  const home = await createTemporaryFolder();
  const workFolderPath = buildCheckerHomePaths(home).workFolderPath;

  await mkdir(workFolderPath);

  for (const folderPath of [home, workFolderPath])
  {
    await chown(folderPath, SPEC_UID, SPEC_GID);
  }

  return { name: 'checker', uid: SPEC_UID, gid: SPEC_GID, home: home };
};

const runSpecScript = (user: CheckerUser, script: string): Promise<CheckerCommandRun> =>
{
  return runAsCheckerUser({
    user: user,
    pathVariable: '/usr/bin:/bin',
    command: ['/bin/sh', '-c', script],
    timeout: { afterMs: 10_000, graceMs: 1000 },
    onStderrLine: () =>
    {
      // The scripts write no line there.
    },
  });
};

// Only root starts a process as another user.
describe.runIf(isRoot)('runAsCheckerUser, started by root', () =>
{
  it('runs the command with the ids of the user, and with no other group', async () =>
  {
    const run = await runSpecScript(await buildSpecUser(), 'id -u; id -G');

    expect(run).toEqual({ end: { kind: 'exited', exitCode: 0 }, stdoutLines: [String(SPEC_UID), String(SPEC_GID)] });
  });

  it('keeps the environment of the process that starts it from the command', async () =>
  {
    const run = await runSpecScript(await buildSpecUser(), `cat /proc/${process.pid}/environ 2>&1 | grep -c denied`);

    expect(run.stdoutLines).toEqual(['1']);
  });
});

// The command lines of the processes the spec user owns, without one that ended and nothing has reaped yet.
const listSpecCommandLines = async (): Promise<string[]> =>
{
  const processIds = (await readdir('/proc')).filter((name) => /^\d+$/u.test(name));
  const commandLines = await Promise.all(processIds.map(async (processId) =>
  {
    // A process may end between the two calls.
    const read = await attemptSystemCall(async () =>
    {
      const { uid } = await stat(`/proc/${processId}`);

      return uid === SPEC_UID ? await readFile(`/proc/${processId}/cmdline`, 'utf8') : '';
    });

    return read.success ? read.value.replaceAll('\0', ' ').trim() : '';
  }));

  return commandLines.filter((commandLine) => commandLine !== '');
};

describe.runIf(isRoot)('endCheckerUserProcesses, started by root', () =>
{
  it('ends what a command stopped by its timeout left running outside its group', async () =>
  {
    const user = await buildSpecUser();
    const run = await runAsCheckerUser({
      user: user,
      pathVariable: '/usr/bin:/bin',
      command: ['/bin/sh', '-c', 'setsid sleep 61 & sleep 62'],
      timeout: { afterMs: 500, graceMs: 100 },
      onStderrLine: () =>
      {
        // The script writes no line there.
      },
    });

    expect(run.end.kind).toBe('timed-out');
    expect(await listSpecCommandLines()).toEqual(['sleep 61']);
    expect(await endCheckerUserProcesses(user)).toEqual({ kind: 'exited', exitCode: 0 });
    await vi.waitFor(async () =>
    {
      expect(await listSpecCommandLines()).toEqual([]);
    });
  });
});

describe('endCheckerUserProcesses', () =>
{
  it('refuses to signal the processes of root', () =>
  {
    expect(() => endCheckerUserProcesses({ name: 'checker', uid: 0, gid: 0, home: '/root' })).toThrow('is root');
  });
});
