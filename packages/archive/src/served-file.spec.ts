import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

import { afterEach, describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import {
  buildBrokenSource,
  buildCountingSource,
  createTemporaryFolder,
  removeTemporaryFolders,
} from './archive.fixtures.ts';
import { computeIntegrity } from './integrity.ts';
import { spoolVerifiedFile } from './served-file.ts';

const FILE_BYTES = Buffer.from('the bytes of a program');
const FILE_TEXT = 'the program serve';

afterEach(async () =>
{
  await removeTemporaryFolders();
});

const spoolFile = (stream: Readable, filePath: string): Promise<BellResult<null>> =>
{
  return spoolVerifiedFile({
    stream: stream,
    filePath: filePath,
    expectedIntegrity: computeIntegrity(FILE_BYTES),
    expectedSizeBytes: FILE_BYTES.length,
    fileText: FILE_TEXT,
  });
};

describe('spoolVerifiedFile', () =>
{
  it('writes the bytes into a file nobody can execute', async () =>
  {
    const filePath = path.join(await createTemporaryFolder(), 'program');

    const spooled = await spoolFile(Readable.from([FILE_BYTES.subarray(0, 5), FILE_BYTES.subarray(5)]), filePath);

    expect(spooled).toEqual({ success: true, value: null });
    expect(await fs.readFile(filePath)).toEqual(FILE_BYTES);
    expect((await fs.stat(filePath)).mode & 0o111).toBe(0);
  });

  it.each([
    {
      case: 'one byte too long',
      bytes: Buffer.concat([FILE_BYTES, Buffer.from('x')]),
      message: `rattlebell got more than the ${FILE_BYTES.length} bytes expected of ${FILE_TEXT}.`,
    },
    {
      case: 'one byte too short',
      bytes: FILE_BYTES.subarray(1),
      message: `rattlebell got ${FILE_BYTES.length - 1} bytes of ${FILE_TEXT}, but ${FILE_BYTES.length} were expected.`,
    },
    {
      case: 'of other bytes',
      bytes: Buffer.alloc(FILE_BYTES.length),
      message: `rattlebell got ${FILE_TEXT} with the integrity ${
        computeIntegrity(Buffer.alloc(FILE_BYTES.length))
      }, but ${computeIntegrity(FILE_BYTES)} was expected.`,
    },
  ])('refuses a file $case and leaves none', async (testCase) =>
  {
    const folderPath = await createTemporaryFolder();

    const spooled = await spoolFile(Readable.from([testCase.bytes]), path.join(folderPath, 'program'));

    expect(spooled).toMatchObject({
      success: false,
      error: { code: 'integrity-mismatch', message: testCase.message },
    });
    expect(await fs.readdir(folderPath)).toEqual([]);
  });

  it('stops an endless stream past the expected size', async () =>
  {
    const counting = buildCountingSource(Buffer.alloc(16 * 1024 * 1024), 64 * 1024);

    await spoolFile(counting.source, path.join(await createTemporaryFolder(), 'program'));

    expect(counting.source.destroyed).toBe(true);
    expect(counting.getPulledByteCount()).toBeLessThan(1024 * 1024);
  });

  it('advises to run again when the stream breaks off, and leaves no file', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const source = buildBrokenSource(FILE_BYTES.subarray(0, 5), new Error('connection reset'));

    const spooled = await spoolFile(source, path.join(folderPath, 'program'));

    expect(spooled).toEqual({
      success: false,
      error: {
        code: 'internal',
        message: `Reading ${FILE_TEXT} failed: connection reset.`,
        fix: expect.stringContaining('Run the same command again') as unknown,
      },
    });
    expect(await fs.readdir(folderPath)).toEqual([]);
  });

  it('keeps a file that stood at the path before, and frees the stream', async () =>
  {
    const filePath = path.join(await createTemporaryFolder(), 'program');
    const source = Readable.from([FILE_BYTES]);
    await fs.writeFile(filePath, 'of another writer');

    const spooled = await spoolFile(source, filePath);

    expect(spooled.success).toBe(false);
    expect(source.destroyed).toBe(true);
    expect(await fs.readFile(filePath, 'utf8')).toBe('of another writer');
  });
});
