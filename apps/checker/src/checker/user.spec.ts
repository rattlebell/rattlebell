import { chmod, lstat, mkdir, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CheckerCommandRun, CheckerUser } from './user.ts';

import { ownUid } from '../proved-program.fixtures.ts';
import { createCheckerFoldersAnew, endCheckerUserProcesses, isHomeOfRunner, runAsCheckerUser } from './user.ts';

afterEach(() =>
{
  vi.restoreAllMocks();
});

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

describe('isHomeOfRunner', () =>
{
  it.each([
    { mode: 0o755, isOfRunner: true },
    { mode: 0o700, isOfRunner: true },
    { mode: 0o775, isOfRunner: false },
    { mode: 0o757, isOfRunner: false },
  ])('answers $isOfRunner for a folder of its own with the mode $mode', async ({ mode, isOfRunner }) =>
  {
    const home = await createTemporaryFolder();

    await chmod(home, mode);

    expect(await isHomeOfRunner(home)).toBe(isOfRunner);
  });

  it('refuses a folder of another user', async () =>
  {
    const home = await createTemporaryFolder();

    await chmod(home, 0o755);
    // The next reading names another user as the one of this program.
    vi.spyOn(process, 'getuid').mockReturnValue(ownUid + 1);

    expect(await isHomeOfRunner(home)).toBe(false);
  });

  it('refuses a link to such a folder, a file, and a path where nothing stands', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const home = join(folderPath, 'home');
    const linkPath = join(folderPath, 'link');
    const filePath = join(folderPath, 'file');

    await mkdir(home, { mode: 0o755 });
    await symlink(home, linkPath);
    await writeFile(filePath, 'a file', { mode: 0o644 });

    expect(await isHomeOfRunner(home)).toBe(true);
    expect(await isHomeOfRunner(linkPath)).toBe(false);
    expect(await isHomeOfRunner(filePath)).toBe(false);
    expect(await isHomeOfRunner(join(folderPath, 'nothing'))).toBe(false);
  });
});

describe('createCheckerFoldersAnew', () =>
{
  it('creates the work folder and the temporary folder in a home without them, and leaves the rest of it', async () =>
  {
    const home = await createTemporaryFolder();

    await writeFile(join(home, 'job.json'), 'a job');

    expect(await createCheckerFoldersAnew(buildOwnUser(home))).toEqual({ success: true, value: null });
    expect((await readdir(home)).toSorted()).toEqual(['job.json', 'tmp', 'work']);
  });

  it.each(['work', 'tmp'])('removes all that stands in the folder %s, and nothing a link there names', async (name) =>
  {
    const home = await createTemporaryFolder();
    const otherFolderPath = await createTemporaryFolder();
    const user = buildOwnUser(home);

    await createCheckerFoldersAnew(user);
    await writeFile(join(otherFolderPath, 'kept'), 'kept');
    await mkdir(join(home, name, 'crate-list', 'packages'), { recursive: true });
    await writeFile(join(home, name, 'crate-list', 'packages', 'left'), 'left');
    await symlink(otherFolderPath, join(home, name, 'link'));

    expect(await createCheckerFoldersAnew(user)).toEqual({ success: true, value: null });
    expect(await readdir(join(home, name))).toEqual([]);
    expect((await stat(join(home, name))).uid).toBe(ownUid);
    expect(await readdir(otherFolderPath)).toEqual(['kept']);
  });

  it.each(['work', 'tmp'])('puts a new folder in the place of a link %s, and leaves what that names', async (name) =>
  {
    const home = await createTemporaryFolder();
    const otherFolderPath = await createTemporaryFolder();

    await writeFile(join(otherFolderPath, 'kept'), 'kept');
    await symlink(otherFolderPath, join(home, name));

    expect(await createCheckerFoldersAnew(buildOwnUser(home))).toEqual({ success: true, value: null });
    expect((await lstat(join(home, name))).isDirectory()).toBe(true);
    expect(await readdir(join(home, name))).toEqual([]);
    expect(await readdir(otherFolderPath)).toEqual(['kept']);
  });

  it('answers why it could not make the folders', async () =>
  {
    const home = join(await createTemporaryFolder(), 'no-home');

    expect(await createCheckerFoldersAnew(buildOwnUser(home))).toEqual({
      success: false,
      error: 'the folders of the checker user could not be made anew: ENOENT',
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

    await createCheckerFoldersAnew(user);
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
