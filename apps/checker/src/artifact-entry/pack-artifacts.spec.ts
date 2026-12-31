import { randomBytes } from 'node:crypto';
import { open, readFile, stat, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { specMainCrateName } from '@rattlebell/contract/artifact-entry.fixtures';
import { describe, expect, it } from 'vitest';

import { getSpecArtifactPath } from '../proof-folder.fixtures.ts';
import { ownUid } from '../proved-program.fixtures.ts';
import { packArtifacts, packOpenFile } from './pack-artifacts.ts';
import { createSpecProofFolder, specPlan } from './save-artifact-entry.fixtures.ts';

// More than one chunk of a stream, and no smaller when packed.
const plainBytes = randomBytes(1024 * 1024);

const packSpecFile = async (
  bounds: { sizeBytes: number; packedMaxBytes: number; },
): Promise<{ packed: Awaited<ReturnType<typeof packOpenFile>>; packedFilePath: string; }> =>
{
  const folderPath = await createTemporaryFolder();
  const packedFilePath = join(folderPath, 'packed');

  await writeFile(join(folderPath, 'plain'), plainBytes);
  await using file = await open(join(folderPath, 'plain'));

  return {
    packed: await packOpenFile({
      file: file,
      sizeBytes: bounds.sizeBytes,
      packedFilePath: packedFilePath,
      packedMaxBytes: bounds.packedMaxBytes,
      signal: new AbortController().signal,
    }),
    packedFilePath: packedFilePath,
  };
};

describe('packOpenFile', () =>
{
  it('packs a file of several chunks and answers the hash and the size of both sides', async () =>
  {
    const { packed, packedFilePath } = await packSpecFile({
      sizeBytes: plainBytes.byteLength,
      packedMaxBytes: 2 * plainBytes.byteLength,
    });
    const packedBytes = await readFile(packedFilePath);

    expect(zstdDecompressSync(packedBytes).equals(plainBytes)).toBe(true);
    expect(packed).toEqual({
      success: true,
      value: {
        plain: { integrity: computeIntegrity(plainBytes), sizeBytes: plainBytes.byteLength },
        packed: { integrity: computeIntegrity(packedBytes), sizeBytes: packedBytes.byteLength },
      },
    });
  });

  it('writes no more than the bound of the packed bytes', async () =>
  {
    const { packed, packedFilePath } = await packSpecFile({
      sizeBytes: plainBytes.byteLength,
      packedMaxBytes: 300_000,
    });

    expect(packed).toEqual({ success: false, error: 'its packed bytes are more than 300000' });
    expect((await stat(packedFilePath)).size).toBeLessThanOrEqual(300_000);
  });

  it.each([
    { title: 'more', sizeBytes: plainBytes.byteLength - 1 },
    { title: 'fewer', sizeBytes: plainBytes.byteLength + 1 },
  ])('takes no file with $title bytes than its size', async ({ sizeBytes }) =>
  {
    const { packed } = await packSpecFile({ sizeBytes: sizeBytes, packedMaxBytes: 2 * plainBytes.byteLength });

    expect(packed).toEqual({ success: false, error: `its bytes are not the ${sizeBytes} of its size` });
  });
});

describe('packArtifacts', () =>
{
  it('ends at an abort in the middle of a file', async () =>
  {
    const proofFolderPath = await createSpecProofFolder();
    const controller = new AbortController();

    // A hole of 8 GiB, which takes seconds to pack and no room on the disk.
    await truncate(
      getSpecArtifactPath({ proofFolderPath: proofFolderPath, crateName: specMainCrateName, kind: 'rti' }),
      8 * 1024 ** 3,
    );

    const packing = packArtifacts({
      plan: specPlan,
      proofFolderPath: proofFolderPath,
      ownerUid: ownUid,
      packedFolderPath: await createTemporaryFolder(),
      signal: controller.signal,
    });

    setTimeout(() =>
    {
      controller.abort();
    }, 100);

    expect(await packing).toEqual({ success: false, error: 'acme__http.rti: it could not be packed: ABORT_ERR' });
  });
});
