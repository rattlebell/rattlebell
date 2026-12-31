import { chmod, mkdir, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import type { CheckerCommandRun, CheckerUser } from './user.ts';

import { ownUid } from '../proved-program.fixtures.ts';
import {
  clearCheckerTemporaryFolder,
  createCheckerFolders,
  endCheckerUserProcesses,
  runAsCheckerUser,
} from './user.ts';

const buildOwnUser = (home: string): CheckerUser =>
{
  return {
    name: 'checker',
    uid: ownUid,
    gid: process.getgid?.() ?? 0,
    home: home,
    startCommand: ['/no-start-program'],
  };
};

describe('clearCheckerTemporaryFolder', () =>
{
  it('removes all that stands in the folder, and nothing a link there names', async () =>
  {
    const home = await createTemporaryFolder();
    const otherFolderPath = await createTemporaryFolder();
    const user = buildOwnUser(home);

    await createCheckerFolders(user);
    await writeFile(join(otherFolderPath, 'kept'), 'kept');
    await mkdir(join(home, 'tmp', 'crate-list', 'packages'), { recursive: true });
    await writeFile(join(home, 'tmp', 'crate-list', 'packages', 'left'), 'left');
    await symlink(otherFolderPath, join(home, 'tmp', 'link'));

    expect(await clearCheckerTemporaryFolder(user)).toEqual({ success: true, value: null });
    expect(await readdir(join(home, 'tmp'))).toEqual([]);
    expect((await stat(join(home, 'tmp'))).uid).toBe(ownUid);
    expect(await readdir(otherFolderPath)).toEqual(['kept']);
  });

  it('puts a new folder in the place of a link, and leaves what that names', async () =>
  {
    const home = await createTemporaryFolder();
    const otherFolderPath = await createTemporaryFolder();

    await writeFile(join(otherFolderPath, 'kept'), 'kept');
    await symlink(otherFolderPath, join(home, 'tmp'));

    expect(await clearCheckerTemporaryFolder(buildOwnUser(home))).toEqual({ success: true, value: null });
    expect(await readdir(join(home, 'tmp'))).toEqual([]);
    expect(await readdir(otherFolderPath)).toEqual(['kept']);
  });

  it('answers why it could not clear the folder', async () =>
  {
    const home = join(await createTemporaryFolder(), 'no-home');

    expect(await clearCheckerTemporaryFolder(buildOwnUser(home))).toEqual({
      success: false,
      error: 'the temporary folder of the checker user could not be cleared: ENOENT',
    });
  });
});

describe('runAsCheckerUser', () =>
{
  const runScript = async (script: string): Promise<CheckerCommandRun & { stderrLines: string[]; }> =>
  {
    const home = await createTemporaryFolder();
    const startProgramPath = join(home, 'start');
    const user: CheckerUser = { ...buildOwnUser(home), startCommand: [startProgramPath] };
    const stderrLines: string[] = [];

    await createCheckerFolders(user);
    await writeFile(startProgramPath, '#!/bin/sh\nshift 2\nexec "$@"\n');
    await chmod(startProgramPath, 0o755);

    const run = await runAsCheckerUser({
      user: user,
      pathVariable: process.env['PATH'] ?? '',
      command: ['/bin/sh', '-c', script],
      timeout: { afterMs: 30_000, graceMs: 1000 },
      onStderrLine: (line) =>
      {
        stderrLines.push(line);
      },
    });

    return { ...run, stderrLines: stderrLines };
  };

  it('answers the lines of stdout, and hands on those of stderr', async () =>
  {
    expect(await runScript('echo one; echo two; echo three >&2')).toEqual({
      end: { kind: 'exited', exitCode: 0 },
      stdoutLines: ['one', 'two'],
      stderrLines: ['three'],
    });
  });

  it('answers no lines for a stdout past its bound, though it is one line without an end', async () =>
  {
    expect(await runScript('head -c 17000000 /dev/zero')).toEqual({
      end: { kind: 'exited', exitCode: 0 },
      stdoutLines: null,
      stderrLines: [],
    });
  });

  it('cuts a long line of stderr, and says where it leaves out the rest', async () =>
  {
    const run = await runScript(
      'echo verdict; yes 123456789 | tr -d "\\n" | head -c 20000 >&2; echo >&2; yes 123456789 | head -c 6000000 >&2',
    );

    expect(run.stdoutLines).toEqual(['verdict']);
    expect(run.stderrLines[0]).toHaveLength(16_384);
    expect(run.stderrLines[1]).toBe('123456789');
    expect(run.stderrLines.at(-1)).toBe('the log leaves out what the command wrote to stderr after 4194304 bytes');
    expect(run.stderrLines.length).toBeLessThan(420_000);
  });
});

describe('endCheckerUserProcesses', () =>
{
  it('refuses to end the processes of its own user', () =>
  {
    expect(() =>
      endCheckerUserProcesses(buildOwnUser('/no-home'), () =>
      {
        // Nothing starts, so no line comes.
      })
    ).toThrow('is the user of the runner');
  });
});
