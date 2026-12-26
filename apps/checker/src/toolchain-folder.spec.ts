import type { RegistryObjectLoad } from './platform-check-storage.ts';
import type { ProvingToolchain, ProvingToolchainArchive } from './proving-toolchain.ts';
import type { ToolchainFolder } from './toolchain-folder.ts';

import { access, constants, readdir, readFile } from 'node:fs/promises';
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

const loadSpecArchive = (archive: ProvingToolchainArchive): Promise<RegistryObjectLoad> =>
{
  return Promise.resolve({ kind: 'found', body: Readable.from([toolchainArchives[archive.kind]]) });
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
    const folder = await prepareToolchainFolder({
      toolchain: getSpecToolchain(),
      toolchainsFolderPath: toolchainsFolderPath,
      loadArchive: loadSpecArchive,
    });
    const folderPath = getReadyFolderPath(folder);

    await access(join(folderPath, 'rattle'), constants.X_OK);

    expect(await readFile(join(folderPath, 'std', 'core.rts'), 'utf8')).toBe('the object of core');
    expect(await readFile(join(folderPath, 'prove', 'linux_logic.hashes'), 'utf8')).toBe('hashes');
    expect((await readdir(toolchainsFolderPath)).map((name) => join(toolchainsFolderPath, name))).toEqual([folderPath]);
  });

  it('takes the folder that stands, and loads no archive', async () =>
  {
    const params = {
      toolchain: getSpecToolchain(),
      toolchainsFolderPath: await createTemporaryFolder(),
      loadArchive: loadSpecArchive,
    };
    const prepared = await prepareToolchainFolder(params);
    const found = await prepareToolchainFolder({
      ...params,
      loadArchive: () =>
      {
        throw new Error('The toolchain stands already.');
      },
    });

    expect(found).toEqual(prepared);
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
      reason: /^the proof-kit archive of the toolchain could not be loaded: NoSuchKey$/u,
    },
    {
      title: 'is not the listed one',
      loadArchive: (archive) => loadSpecArchive({ ...archive, kind: 'proof-kit' }),
      reason: /^the build archive of the toolchain could not be unpacked: .+/u,
    },
  ])('fails for an archive that $title, and leaves no folder a later check would take', async (testCase) =>
  {
    const toolchainsFolderPath = await createTemporaryFolder();
    const folder = await prepareToolchainFolder({
      toolchain: getSpecToolchain(),
      toolchainsFolderPath: toolchainsFolderPath,
      loadArchive: testCase.loadArchive,
    });

    expect(folder).toEqual({ kind: 'failed', reason: expect.stringMatching(testCase.reason) as unknown });
    expect(await readdir(toolchainsFolderPath)).toEqual([]);
  });
});
