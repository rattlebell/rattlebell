import type { Result } from '@rattlebell/contract/errors';
import type { FileHandle } from 'node:fs/promises';

import type { ProverFileFault } from './prover-file.ts';

import { execFile } from 'node:child_process';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import { ownUid } from './proved-program.fixtures.ts';
import { readProverFile } from './prover-file.ts';

const runCommand = promisify(execFile);

const FILE_TEXT = 'four';

type ReadSpecFile = (file: FileHandle, sizeBytes: number) => Promise<Result<string, string>>;

const readSizeAndText: ReadSpecFile = async (file, sizeBytes) =>
{
  return { success: true, value: `${sizeBytes} ${await file.readFile('utf8')}` };
};

// The upper bound is the size of the text.
const readSpecFile = async (params: {
  leave: (filePath: string, folderPath: string) => Promise<unknown>;
  ownerUid?: number;
  // 0 when left out.
  minBytes?: number;
  read?: ReadSpecFile;
}): Promise<Result<string, ProverFileFault>> =>
{
  const folderPath = await createTemporaryFolder();
  const filePath = join(folderPath, 'left');

  await params.leave(filePath, folderPath);

  return readProverFile({
    filePath: filePath,
    ownerUid: params.ownerUid ?? ownUid,
    minBytes: params.minBytes ?? 0,
    maxBytes: FILE_TEXT.length,
    read: params.read ?? readSizeAndText,
  });
};

const leaveText = (filePath: string): Promise<void> =>
{
  return writeFile(filePath, FILE_TEXT);
};

describe('readProverFile', () =>
{
  it('hands over a file as large as the bound with its size', async () =>
  {
    expect(await readSpecFile({ leave: leaveText })).toEqual({ success: true, value: '4 four' });
  });

  it('hands over an empty file where the lower bound allows it', async () =>
  {
    expect(await readSpecFile({ leave: (filePath) => writeFile(filePath, '') })).toEqual({
      success: true,
      value: '0 ',
    });
  });

  it.each<{
    title: string;
    leave: (filePath: string, folderPath: string) => Promise<unknown>;
    ownerUid?: number;
    minBytes?: number;
    fault: ProverFileFault;
  }>([
    {
      title: 'no file',
      leave: () => Promise.resolve(),
      fault: { kind: 'missing', reason: 'its file could not be read: ENOENT' },
    },
    {
      title: 'a link',
      leave: async (filePath, folderPath) =>
      {
        await leaveText(join(folderPath, 'other'));
        await symlink(join(folderPath, 'other'), filePath);
      },
      fault: { kind: 'unusable', reason: 'its file could not be read: ELOOP' },
    },
    {
      title: 'a folder',
      leave: (filePath) => mkdir(filePath),
      fault: { kind: 'unusable', reason: 'it is no regular file' },
    },
    {
      title: 'a pipe, without waiting for its writer',
      leave: (filePath) => runCommand('mkfifo', [filePath]),
      fault: { kind: 'unusable', reason: 'it is no regular file' },
    },
    {
      title: 'a file of another user',
      leave: leaveText,
      ownerUid: ownUid + 1,
      fault: { kind: 'unusable', reason: 'its file belongs to another user' },
    },
    {
      title: 'a file above the bound',
      leave: (filePath) => writeFile(filePath, 'fives'),
      fault: { kind: 'unusable', reason: 'its file has 5 bytes, not 0 to 4' },
    },
    {
      title: 'a file below the lower bound',
      leave: (filePath) => writeFile(filePath, 'two'),
      minBytes: 4,
      fault: { kind: 'unusable', reason: 'its file has 3 bytes, not 4 to 4' },
    },
  ])('answers the fault of $title', async (testCase) =>
  {
    const read = await readSpecFile({
      leave: testCase.leave,
      ownerUid: testCase.ownerUid ?? ownUid,
      minBytes: testCase.minBytes ?? 0,
    });

    expect(read).toEqual({ success: false, error: testCase.fault });
  });

  it('answers the reason the read gives', async () =>
  {
    const read: ReadSpecFile = () => Promise.resolve({ success: false, error: 'it holds the wrong text' });

    expect(await readSpecFile({ leave: leaveText, read: read })).toEqual({
      success: false,
      error: { kind: 'unusable', reason: 'it holds the wrong text' },
    });
  });

  it('takes no file for missing where the read misses another one', async () =>
  {
    const read: ReadSpecFile = async () =>
    {
      return { success: true, value: await readFile('/nowhere/at/all', 'utf8') };
    };

    expect(await readSpecFile({ leave: leaveText, read: read })).toEqual({
      success: false,
      error: { kind: 'unusable', reason: 'its file could not be read: ENOENT' },
    });
  });

  it('closes the file after a read that throws', async () =>
  {
    const openedFiles: FileHandle[] = [];
    const read: ReadSpecFile = (file) =>
    {
      openedFiles.push(file);

      throw new TypeError('a bug');
    };

    await expect(readSpecFile({ leave: leaveText, read: read })).rejects.toThrow('a bug');
    expect(openedFiles.map((file) => file.fd)).toEqual([-1]);
  });
});
