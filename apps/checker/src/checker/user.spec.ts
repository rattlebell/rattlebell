import { mkdir, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import type { CheckerUser } from './user.ts';

import { ownUid } from '../proved-program.fixtures.ts';
import { clearCheckerTemporaryFolder, createCheckerFolders, endCheckerUserProcesses } from './user.ts';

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
