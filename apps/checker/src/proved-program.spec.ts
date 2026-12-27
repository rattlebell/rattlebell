import { execFile } from 'node:child_process';
import { mkdir, symlink, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { Result } from '@rattlebell/contract/errors';

import { removeTemporaryFolders } from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { afterEach, describe, expect, it } from 'vitest';

import { loadProvedProgram } from './proved-program.ts';

const PROGRAM = Buffer.from('the bytes of a program');
const OWN_UID = process.getuid?.() ?? 0;

const runCommand = promisify(execFile);

// Leaves what stands at the path of the program, and loads it.
const loadSpecProgram = async (
  leave: (filePath: string, folderPath: string) => Promise<unknown>,
  ownerUid = OWN_UID,
): Promise<Result<Buffer, string>> =>
{
  const folderPath = await createTemporaryFolder();
  const filePath = join(folderPath, 'serve');

  await leave(filePath, folderPath);

  return loadProvedProgram({ filePath: filePath, ownerUid: ownerUid, integrity: computeIntegrity(PROGRAM) });
};

afterEach(async () =>
{
  await removeTemporaryFolders();
});

describe('loadProvedProgram', () =>
{
  it('answers the bytes of a file with the integrity the proof said', async () =>
  {
    expect(await loadSpecProgram((filePath) => writeFile(filePath, PROGRAM))).toEqual({
      success: true,
      value: PROGRAM,
    });
  });

  it.each<{
    title: string;
    leave: (filePath: string, folderPath: string) => Promise<unknown>;
    ownerUid?: number;
    reason: string;
  }>([
    {
      title: 'no file',
      leave: () => Promise.resolve(),
      reason: 'its file could not be read: ENOENT',
    },
    {
      title: 'a link, also one to the program itself',
      leave: async (filePath, folderPath) =>
      {
        await writeFile(join(folderPath, 'other'), PROGRAM);
        await symlink(join(folderPath, 'other'), filePath);
      },
      reason: 'its file could not be read: ELOOP',
    },
    {
      title: 'a folder',
      leave: (filePath) => mkdir(filePath),
      reason: 'it is no regular file',
    },
    {
      title: 'a pipe, without waiting for its writer',
      leave: (filePath) => runCommand('mkfifo', [filePath]),
      reason: 'it is no regular file',
    },
    {
      title: 'a file of another user, such as one of root behind a link in the place of its folder',
      leave: (filePath) => writeFile(filePath, PROGRAM),
      ownerUid: OWN_UID + 1,
      reason: 'its file belongs to another user',
    },
    {
      title: 'an empty file',
      leave: (filePath) => writeFile(filePath, ''),
      reason: 'its file has 0 bytes, not 1 to 52428800',
    },
    {
      title: 'a file above the bound of a program',
      leave: async (filePath) =>
      {
        await writeFile(filePath, PROGRAM);
        await truncate(filePath, 52_428_801);
      },
      reason: 'its file has 52428801 bytes, not 1 to 52428800',
    },
    {
      title: 'another file than the proved one',
      leave: (filePath) => writeFile(filePath, 'the bytes of another program'),
      reason: 'its file is not the one the proof is of',
    },
  ])('answers why it takes no $title', async (testCase) =>
  {
    expect(await loadSpecProgram(testCase.leave, testCase.ownerUid)).toEqual({
      success: false,
      error: testCase.reason,
    });
  });
});
