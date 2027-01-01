import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout } from 'node:timers/promises';

import { describe, expect, it, onTestFinished } from 'vitest';

import { gatherChildProcess } from '@rattlebell/child-process/child-process';
import { specSourceCommand } from '@rattlebell/child-process/source-command.fixtures';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { ServedFileBytes } from './served-file.ts';

import { buildBrokenSource, buildCountingSource } from './archive.fixtures.ts';
import { computeIntegrity } from './integrity.ts';
import { drainServedFile, gatherServedFile, gatherVerifiedFile, spoolVerifiedFile } from './served-file.ts';

const FILE_BYTES = Buffer.from('the bytes of a program');
const FILE_TEXT = 'the program serve';
const SERVED_FILE_URL = new URL('./served-file.ts', import.meta.url).href;

const SIZE_FAULT: BellError = { code: 'integrity-mismatch', message: 'Too long.', fix: 'Run it again.' };

// Each differs in one way from FILE_BYTES, which the caller expects.
const refusedFiles = [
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
];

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

// A stream that fails at once raises its error before the file opens, and no process survives an error that nobody
// listens to, so the spool runs in a process of its own.
const buildFailingSpoolScript = (filePath: string): string =>
{
  return `const { Readable } = await import('node:stream');
const { spoolVerifiedFile } = await import(${JSON.stringify(SERVED_FILE_URL)});
const source = new Readable({ read() { this.push(null); } });
source.destroy(new Error('permission denied'));
const spooled = await spoolVerifiedFile({
  stream: source,
  filePath: ${JSON.stringify(filePath)},
  expectedIntegrity: ${JSON.stringify(computeIntegrity(FILE_BYTES))},
  expectedSizeBytes: ${FILE_BYTES.length},
  fileText: ${JSON.stringify(FILE_TEXT)},
});
console.log(JSON.stringify(spooled));
`;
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

  it.each(refusedFiles)('refuses a file $case, and frees the stream', async (testCase) =>
  {
    const source = Readable.from([testCase.bytes]);

    const spooled = await spoolFile(source, path.join(await createTemporaryFolder(), 'program'));

    expect(spooled).toMatchObject({
      success: false,
      error: { code: 'integrity-mismatch', message: testCase.message },
    });
    expect(source.destroyed).toBe(true);
  });

  it('stops an endless stream past the expected size', async () =>
  {
    const counting = buildCountingSource(Buffer.alloc(16 * 1024 * 1024), 64 * 1024);

    await spoolFile(counting.source, path.join(await createTemporaryFolder(), 'program'));

    expect(counting.source.destroyed).toBe(true);
    expect(counting.getPulledByteCount()).toBeLessThan(1024 * 1024);
  });

  it.each([0, 1, 200_000])('takes a file of %i bytes where nothing names its size', async (sizeBytes) =>
  {
    const filePath = path.join(await createTemporaryFolder(), 'program');
    const bytes = Buffer.alloc(sizeBytes, 'x');

    const spooled = await spoolVerifiedFile({
      stream: Readable.from([bytes]),
      filePath: filePath,
      expectedIntegrity: computeIntegrity(bytes),
      expectedSizeBytes: null,
      fileText: FILE_TEXT,
    });

    expect(spooled).toEqual({ success: true, value: null });
    expect(await fs.readFile(filePath)).toEqual(bytes);
  });

  it('refuses a file with another integrity where nothing names its size', async () =>
  {
    const bytes = Buffer.from('other bytes');

    const spooled = await spoolVerifiedFile({
      stream: Readable.from([bytes]),
      filePath: path.join(await createTemporaryFolder(), 'program'),
      expectedIntegrity: computeIntegrity(FILE_BYTES),
      expectedSizeBytes: null,
      fileText: FILE_TEXT,
    });

    expect(spooled).toMatchObject({
      success: false,
      error: {
        code: 'integrity-mismatch',
        message: `rattlebell got ${FILE_TEXT} with the integrity ${computeIntegrity(bytes)}, but ${
          computeIntegrity(FILE_BYTES)
        } was expected.`,
      },
    });
  });

  it.each([
    { case: 'breaks off with an error', failure: new Error('connection reset'), cause: 'connection reset' },
    { case: 'closes before its end', failure: null, cause: 'Premature close' },
  ])('advises to run again when the stream $case, and frees it', async (testCase) =>
  {
    const source = buildBrokenSource(FILE_BYTES.subarray(0, 5), testCase.failure);

    const spooled = await spoolFile(source, path.join(await createTemporaryFolder(), 'program'));

    expect(spooled).toEqual({
      success: false,
      error: {
        code: 'internal',
        message: `Reading ${FILE_TEXT} failed: ${testCase.cause}.`,
        fix: expect.stringContaining('Run the same command again') as unknown,
      },
    });
    expect(source.destroyed).toBe(true);
  });

  it('answers the failure of a stream that fails before the file opens, and the process goes on', async () =>
  {
    const folderPath = await createTemporaryFolder();

    const gathered = await gatherChildProcess({
      command: [
        ...specSourceCommand,
        '--input-type=module',
        '-e',
        buildFailingSpoolScript(path.join(folderPath, 'program')),
      ],
      folderPath: folderPath,
      env: {},
      timeout: null,
    });

    expect(gathered.outcome).toEqual({ kind: 'exited', exitCode: 0 });
    expect(JSON.parse(gathered.outputText)).toEqual({
      success: false,
      error: {
        code: 'internal',
        message: `Reading ${FILE_TEXT} failed: permission denied.`,
        fix: expect.stringContaining('Run the same command again') as unknown,
      },
    });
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

describe('gatherServedFile', () =>
{
  const gatherFile = (stream: Readable, maxSizeBytes: number): Promise<BellResult<ServedFileBytes>> =>
  {
    return gatherServedFile((writeChunk) =>
    {
      return drainServedFile({
        stream: stream,
        fileText: FILE_TEXT,
        findSizeFault: (sizeBytes) => sizeBytes > maxSizeBytes ? SIZE_FAULT : null,
        writeChunk: writeChunk,
      });
    });
  };

  it.each([
    { case: 'of several chunks', chunks: [FILE_BYTES.subarray(0, 5), FILE_BYTES.subarray(5)], bytes: FILE_BYTES },
    { case: 'without a byte', chunks: [], bytes: Buffer.alloc(0) },
  ])('gives the bytes of a file $case with their size and hash', async (testCase) =>
  {
    expect(await gatherFile(Readable.from(testCase.chunks), FILE_BYTES.length)).toEqual({
      success: true,
      value: {
        bytes: testCase.bytes,
        sizeBytes: testCase.bytes.length,
        integrity: computeIntegrity(testCase.bytes),
      },
    });
  });

  it('answers the fault of the drain, and no byte', async () =>
  {
    expect(await gatherFile(Readable.from([FILE_BYTES]), FILE_BYTES.length - 1))
      .toEqual({ success: false, error: SIZE_FAULT });
  });
});

describe('gatherVerifiedFile', () =>
{
  const gatherFile = (stream: Readable): Promise<BellResult<Buffer>> =>
  {
    return gatherVerifiedFile({
      stream: stream,
      expectedIntegrity: computeIntegrity(FILE_BYTES),
      expectedSizeBytes: FILE_BYTES.length,
      fileText: FILE_TEXT,
    });
  };

  it('gives the very bytes expected', async () =>
  {
    expect(await gatherFile(Readable.from([FILE_BYTES.subarray(0, 5), FILE_BYTES.subarray(5)])))
      .toEqual({ success: true, value: FILE_BYTES });
  });

  it.each(refusedFiles)('refuses a file $case, and frees the stream', async (testCase) =>
  {
    const source = Readable.from([testCase.bytes]);

    expect(await gatherFile(source)).toMatchObject({
      success: false,
      error: { code: 'integrity-mismatch', message: testCase.message },
    });
    expect(source.destroyed).toBe(true);
  });

  it('stops a stream past the expected size before it ends', async () =>
  {
    const counting = buildCountingSource(Buffer.alloc(16 * 1024 * 1024), 64 * 1024);

    expect(await gatherFile(counting.source)).toMatchObject({ success: false, error: { code: 'integrity-mismatch' } });
    expect(counting.source.destroyed).toBe(true);
    expect(counting.getPulledByteCount()).toBeLessThan(1024 * 1024);
  });

  it('answers the failure of a stream that breaks off, and frees it', async () =>
  {
    const source = buildBrokenSource(FILE_BYTES.subarray(0, 5), new Error('connection reset'));

    expect(await gatherFile(source)).toMatchObject({
      success: false,
      error: { code: 'internal', message: `Reading ${FILE_TEXT} failed: connection reset.` },
    });
    expect(source.destroyed).toBe(true);
  });
});

describe('drainServedFile', () =>
{
  const CHUNK = Buffer.alloc(4, 1);
  const writeFault: BellError = { code: 'internal', message: 'The disk is full.', fix: 'Free some space.' };

  it.each([
    {
      case: 'past the size, which it never writes',
      maxSizeBytes: 10,
      writeMaxCount: 10,
      fault: SIZE_FAULT,
      written: 2,
    },
    { case: 'after a failed write', maxSizeBytes: 100, writeMaxCount: 1, fault: writeFault, written: 1 },
  ])('stops $case, and leaves no error of the stream to anybody', async (testCase) =>
  {
    // Endless, and fails once more while it closes, as a connection does.
    const source = new Readable({
      read(): void
      {
        this.push(CHUNK);
      },
      destroy: (_, callback) =>
      {
        setImmediate(() =>
        {
          callback(new Error('socket hang up'));
        });
      },
    });
    const errorsOfNobody: unknown[] = [];
    const recordError = (error: unknown): void =>
    {
      errorsOfNobody.push(error);
    };
    process.on('uncaughtException', recordError);
    process.on('unhandledRejection', recordError);
    onTestFinished(() =>
    {
      process.off('uncaughtException', recordError);
      process.off('unhandledRejection', recordError);
    });
    const written: Buffer[] = [];

    const drained = await drainServedFile({
      stream: source,
      fileText: FILE_TEXT,
      findSizeFault: (sizeBytes) => sizeBytes > testCase.maxSizeBytes ? SIZE_FAULT : null,
      writeChunk: (chunk) =>
      {
        if (written.length === testCase.writeMaxCount)
        {
          return Promise.resolve({ success: false, error: writeFault });
        }

        written.push(chunk);

        return Promise.resolve({ success: true, value: null });
      },
    });

    expect(drained).toEqual({ success: false, error: testCase.fault });
    expect(written).toEqual(Array.from({ length: testCase.written }, () => CHUNK));
    expect(source.destroyed).toBe(true);

    await setTimeout(20);
    expect(source.closed).toBe(true);
    expect(errorsOfNobody).toEqual([]);
  });
});
