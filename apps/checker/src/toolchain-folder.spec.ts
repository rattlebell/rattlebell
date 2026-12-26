import type { ListedCompilerArchive } from '@rattlebell/contract/listed-toolchains';

import type { RegistryObjectLoad } from './platform-check-storage.ts';
import type { ProvingToolchain } from './proving-toolchain.ts';
import type { ToolchainFolder } from './toolchain-folder.ts';

import { access, constants, lstat, readdir, readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import { checkIdentity } from './checked-packages.fixtures.ts';
import { findProvingToolchain } from './proving-toolchain.ts';
import { listedToolchain, toolchainArchives } from './spec-toolchain.fixtures.ts';
import { prepareToolchainFolder } from './toolchain-folder.ts';

const getSpecToolchain = (): ProvingToolchain =>
{
  const toolchain = findProvingToolchain([listedToolchain], checkIdentity.compiler);

  if (toolchain === null)
  {
    throw new Error('The spec lists its toolchain without a proof kit.');
  }

  return toolchain;
};

const loadSpecArchive = (archive: ListedCompilerArchive): Promise<RegistryObjectLoad> =>
{
  return Promise.resolve({ kind: 'found', body: Readable.from([toolchainArchives[archive.kind]]) });
};

const refuseLoad = (): never =>
{
  throw new Error('No archive is to be loaded.');
};

const prepareSpecToolchain = (
  toolchainsFolderPath: string,
  loadArchive: (archive: ListedCompilerArchive) => Promise<RegistryObjectLoad> = loadSpecArchive,
): Promise<ToolchainFolder> =>
{
  return prepareToolchainFolder({
    toolchain: getSpecToolchain(),
    toolchainsFolderPath: toolchainsFolderPath,
    loadArchive: loadArchive,
  });
};

const getReadyFolderPath = (folder: ToolchainFolder): string =>
{
  if (folder.kind === 'failed')
  {
    throw new Error(`The toolchain was not prepared: ${folder.reason}.`);
  }

  return folder.folderPath;
};

describe('prepareToolchainFolder', () =>
{
  it('unpacks both archives into one folder, and leaves nothing beside it', async () =>
  {
    const toolchainsFolderPath = await createTemporaryFolder();
    const folderPath = getReadyFolderPath(await prepareSpecToolchain(toolchainsFolderPath));

    await access(join(folderPath, 'rattle'), constants.X_OK);

    expect(await readFile(join(folderPath, 'std', 'core.rts'), 'utf8')).toBe('the object of core');
    expect(await readFile(join(folderPath, 'prove', 'linux_logic.hashes'), 'utf8')).toBe('hashes');
    expect((await readdir(toolchainsFolderPath)).map((name) => join(toolchainsFolderPath, name))).toEqual([folderPath]);
  });

  it('owns every file of the folder, which another user can only read', async () =>
  {
    const folderPath = getReadyFolderPath(await prepareSpecToolchain(await createTemporaryFolder()));
    const paths = [
      folderPath,
      ...(await readdir(folderPath, { recursive: true })).map((path) => join(folderPath, path)),
    ];
    const entries = (await Promise.all(paths.map((path) => lstat(path)))).filter((entry) => !entry.isSymbolicLink());

    expect(entries.every((entry) => entry.uid === process.getuid?.())).toBe(true);
    expect(entries.every((entry) => (entry.mode & 0o022) === 0)).toBe(true);
    expect(entries.every((entry) => (entry.mode & 0o004) !== 0)).toBe(true);
  });

  it('takes the folder that stands, and loads no archive', async () =>
  {
    const toolchainsFolderPath = await createTemporaryFolder();
    const prepared = await prepareSpecToolchain(toolchainsFolderPath);

    expect(await prepareSpecToolchain(toolchainsFolderPath, refuseLoad)).toEqual(prepared);
  });

  it('fails for a link in the place of the folder, and follows it nowhere', async () =>
  {
    const toolchainsFolderPath = await createTemporaryFolder();
    const folderPath = getReadyFolderPath(await prepareSpecToolchain(toolchainsFolderPath));
    const otherFolderPath = join(toolchainsFolderPath, 'other');

    await rename(folderPath, otherFolderPath);
    await symlink(otherFolderPath, folderPath);

    expect(await prepareSpecToolchain(toolchainsFolderPath, refuseLoad)).toEqual({
      kind: 'failed',
      reason: `${folderPath}, where the toolchain belongs, is no folder`,
    });
  });

  it('fails with the code of the system where the folder cannot be read', async () =>
  {
    const filePath = join(await createTemporaryFolder(), 'file');

    await writeFile(filePath, '');

    expect(await prepareSpecToolchain(filePath, refuseLoad)).toEqual({
      kind: 'failed',
      reason: 'the folder of the toolchain could not be read: ENOTDIR',
    });
  });

  it.each<{ title: string; loadArchive: typeof loadSpecArchive; reason: RegExp; }>([
    {
      title: 'does not load',
      loadArchive: (archive) =>
      {
        return archive.kind === 'build'
          ? loadSpecArchive(archive)
          : Promise.resolve({ kind: 'failed', reason: 'NoSuchKey' });
      },
      reason: /^the archive of the proof kit could not be loaded: NoSuchKey$/u,
    },
    {
      title: 'is not the listed one',
      loadArchive: (archive) => loadSpecArchive({ ...archive, kind: 'proof-kit' }),
      reason: /^the archive of the toolchain could not be unpacked: .+/u,
    },
  ])('fails for an archive that $title, and leaves no folder a later check would take', async (testCase) =>
  {
    const toolchainsFolderPath = await createTemporaryFolder();
    const folder = await prepareSpecToolchain(toolchainsFolderPath, testCase.loadArchive);

    expect(folder).toEqual({ kind: 'failed', reason: expect.stringMatching(testCase.reason) as unknown });
    expect(await readdir(toolchainsFolderPath)).toEqual([]);
  });
});
