import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { unzipSync } from 'fflate';
import { afterEach, expect, it } from 'vitest';

import {
  createTemporaryFolder,
  PACKAGE_MANIFEST,
  removeTemporaryFolders,
  writeFolderFiles,
} from './archive.fixtures.ts';
import { buildCargoArchive } from './cargo-archive.ts';
import { packPackageFolder } from './pack.ts';

const commit = '57318d650629bd6132e010705795f61ebf44e219';

it('makes the same library archive and digest from a tarball twice', async () =>
{
  const folder = fileURLToPath(new URL('../../../examples/bell_example_shout/', import.meta.url));
  const packed = await packPackageFolder(folder);
  if (!packed.success)
  {
    throw new Error(packed.error.message);
  }
  const first = await buildCargoArchive(packed.value.bytes, commit);
  const second = await buildCargoArchive(packed.value.bytes, commit);
  expect(first.bytes).toEqual(second.bytes);
  expect(first.sha256).toBe('dff1eb8c9c796896cc19ee9e6a7b26a3fd94061a1c2a1c5e13f008384f8bce39');
  expect(first.sha256).toBe(createHash('sha256').update(second.bytes).digest('hex'));
  const files = unzipSync(first.bytes);
  const prefix = 'bell_example_shout-0.1.1/';
  expect(Object.keys(files)).toEqual([
    prefix + 'LICENSE',
    prefix + 'Rattle.json',
    prefix + 'bell_example_shout/proofs/Lib.antt',
    prefix + 'bell_example_shout/src/lib.rt',
  ]);
  expect(JSON.parse(new TextDecoder().decode(files[prefix + 'Rattle.json']))).toEqual({
    name: 'bell_example_shout',
    version: '0.1.1',
    rattle: commit,
    requires: { bell_example_greeting: '0.1.1' },
    crates: { bell_example_shout: { path: 'bell_example_shout', deps: ['std', 'bell_example_greeting'] } },
  });
});
it('refuses unreadable tarballs', async () =>
{
  await expect(buildCargoArchive(new Uint8Array([0]), commit)).rejects.toThrow();
});
afterEach(removeTemporaryFolders);
it.each(['src/main.rt', 'src/lib.rs', 'src/con.rt', 'src/build/helper.rt'])(
  'rejects a conflicting root or unsafe path %s',
  async (path) =>
  {
    const folder = await createTemporaryFolder();
    await writeFolderFiles(folder, {
      'rattlebell.json': JSON.stringify(PACKAGE_MANIFEST),
      'src/lib.rt': '',
      [path]: 'x',
    });
    const packed = await packPackageFolder(folder);
    if (!packed.success)
    {
      throw new Error(packed.error.message);
    }
    await expect(buildCargoArchive(packed.value.bytes, commit)).rejects.toThrow();
  },
);
