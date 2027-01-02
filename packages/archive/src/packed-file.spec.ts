import type { BellResult } from '@rattlebell/contract/errors';

import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import { computeIntegrity, computeSizedIntegrity } from './integrity.ts';
import { unpackVerifiedFile } from './packed-file.ts';

const FILE_BYTES = Buffer.from('the bytes of a built file');
const OTHER_BYTES = Buffer.from('the bytes of other files.');
const FILE_TEXT = 'the file core_text.rti';

type SpecUnpack = {
  unpacked: BellResult<null>;
  filePath: string;
};

// Unpacks a file that holds the given bytes, or one that is missing for null, where FILE_BYTES are expected.
const unpackSpecFile = async (packedBytes: Buffer | null): Promise<SpecUnpack> =>
{
  const folderPath = await createTemporaryFolder();
  const packedFilePath = join(folderPath, 'core_text.rti.zst');
  const filePath = join(folderPath, 'core_text.rti');

  if (packedBytes !== null)
  {
    await writeFile(packedFilePath, packedBytes);
  }

  const unpacked = await unpackVerifiedFile({
    packedFilePath: packedFilePath,
    filePath: filePath,
    expected: computeSizedIntegrity(FILE_BYTES),
    fileText: FILE_TEXT,
  });

  return { unpacked: unpacked, filePath: filePath };
};

describe('unpackVerifiedFile', () =>
{
  it('writes the unpacked bytes', async () =>
  {
    const { unpacked, filePath } = await unpackSpecFile(zstdCompressSync(FILE_BYTES));

    expect(unpacked).toEqual({ success: true, value: null });
    expect(await readFile(filePath)).toEqual(FILE_BYTES);
  });

  it.each([
    {
      title: 'unpacks to other bytes of the same size',
      packedBytes: zstdCompressSync(OTHER_BYTES),
      code: 'integrity-mismatch',
      message: `rattlebell got ${FILE_TEXT} with the integrity ${computeIntegrity(OTHER_BYTES)}, but ${
        computeIntegrity(FILE_BYTES)
      } was expected.`,
    },
    {
      title: 'unpacks to fewer bytes',
      packedBytes: zstdCompressSync(FILE_BYTES.subarray(1)),
      code: 'integrity-mismatch',
      message: `rattlebell got ${FILE_BYTES.length - 1} bytes of ${FILE_TEXT}, but ${FILE_BYTES.length} were expected.`,
    },
    {
      title: 'is not packed',
      packedBytes: FILE_BYTES,
      code: 'internal',
      message: `Reading ${FILE_TEXT} failed: Unknown frame descriptor.`,
    },
    {
      title: 'is missing',
      packedBytes: null,
      code: 'internal',
      message: `Reading ${FILE_TEXT} failed: ENOENT`,
    },
  ])('refuses a file that $title', async ({ packedBytes, code, message }) =>
  {
    const { unpacked } = await unpackSpecFile(packedBytes);

    expect(unpacked).toMatchObject({
      success: false,
      error: { code: code, message: expect.stringContaining(message) as unknown },
    });
  });

  it('stops a file that unpacks to more bytes at the size expected', async () =>
  {
    const { unpacked, filePath } = await unpackSpecFile(zstdCompressSync(Buffer.alloc(64 * 1024 * 1024)));

    expect(unpacked).toMatchObject({
      success: false,
      error: {
        code: 'integrity-mismatch',
        message: `rattlebell got more than the ${FILE_BYTES.length} bytes expected of ${FILE_TEXT}.`,
      },
    });
    expect((await stat(filePath)).size).toBeLessThanOrEqual(FILE_BYTES.length);
  });
});
