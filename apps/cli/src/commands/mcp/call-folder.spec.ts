import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { getSpecError } from '../../testing/bell-result.ts';
import { createTemporaryFolder } from '../../testing/temporary-folder.ts';
import { findCallFolder } from './call-folder.ts';

type SpecFolders = {
  // Holds the folder packages/geometry and the file README.md.
  serverFolderPath: string;
  // A folder beside it, whose path starts with the same text.
  outsideFolderPath: string;
};

const setUpSpecFolders = async (): Promise<SpecFolders> =>
{
  const rootFolderPath = await realpath(await createTemporaryFolder());
  const serverFolderPath = join(rootFolderPath, 'project');
  const outsideFolderPath = join(rootFolderPath, 'project-secret');

  await mkdir(join(serverFolderPath, 'packages/geometry'), { recursive: true });
  await mkdir(outsideFolderPath);
  await writeFile(join(serverFolderPath, 'README.md'), 'Read me.\n');

  return { serverFolderPath: serverFolderPath, outsideFolderPath: outsideFolderPath };
};

describe('findCallFolder', () =>
{
  it('takes the folder of the server, and one in it by a relative and by an absolute path', async () =>
  {
    const { serverFolderPath } = await setUpSpecFolders();
    const innerPath = join(serverFolderPath, 'packages', 'geometry');
    const folders = [undefined, '.', serverFolderPath, 'packages/geometry', innerPath, 'packages/../packages/geometry'];

    const found = await Promise.all(folders.map((folder) =>
    {
      return findCallFolder({ serverFolderPath: serverFolderPath, folder: folder });
    }));

    expect(found.map((folderPath) => folderPath.success ? folderPath.value : folderPath.error)).toEqual([
      serverFolderPath,
      serverFolderPath,
      serverFolderPath,
      innerPath,
      innerPath,
      innerPath,
    ]);
  });

  it('follows each link: one that stays in the folder of the server leads on, one that leaves it does not', async () =>
  {
    const { serverFolderPath, outsideFolderPath } = await setUpSpecFolders();

    // A junction on Windows, which needs no privilege.
    await symlink(join(serverFolderPath, 'packages'), join(serverFolderPath, 'inner'), 'junction');
    await symlink(outsideFolderPath, join(serverFolderPath, 'outer'), 'junction');

    expect(await findCallFolder({ serverFolderPath: serverFolderPath, folder: 'inner/geometry' })).toEqual({
      success: true,
      value: join(serverFolderPath, 'packages', 'geometry'),
    });
    expect(getSpecError(await findCallFolder({ serverFolderPath: serverFolderPath, folder: 'outer' })).code).toBe(
      'invalid-request',
    );
  });

  it.each(['..', '/', '../project-secret', 'README.md', 'missing', 'a\0b'])(
    'refuses %j',
    async (folder) =>
    {
      const { serverFolderPath } = await setUpSpecFolders();

      const error = getSpecError(await findCallFolder({ serverFolderPath: serverFolderPath, folder: folder }));

      expect(error.code).toBe('invalid-request');
      expect(error.fix).toContain(serverFolderPath);
    },
  );

  it('refuses a folder outside in the same words whether it exists or not', async () =>
  {
    const { serverFolderPath } = await setUpSpecFolders();
    const [existing, missing] = await Promise.all(['../project-secret', '../project-nothing'].map(async (folder) =>
    {
      const error = getSpecError(await findCallFolder({ serverFolderPath: serverFolderPath, folder: folder }));

      return { ...error, message: error.message.replace(folder, '<folder>') };
    }));

    expect(existing).toEqual(missing);
  });
});
