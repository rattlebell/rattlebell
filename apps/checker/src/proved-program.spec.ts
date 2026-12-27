import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';

import { removeTemporaryFolders } from '@rattlebell/archive/archive.fixtures';
import { afterEach, describe, expect, it } from 'vitest';

import { loadSpecProgram, programBytes } from './proved-program.fixtures.ts';

const runCommand = promisify(execFile);

afterEach(async () =>
{
  await removeTemporaryFolders();
});

describe('loadProvedProgram', () =>
{
  it('answers the bytes of a file with the integrity the proof said', async () =>
  {
    expect(await loadSpecProgram((filePath) => writeFile(filePath, programBytes))).toEqual({
      success: true,
      value: programBytes,
    });
  });

  it.each<{
    title: string;
    leave: (filePath: string) => Promise<unknown>;
    reason: string;
  }>([
    {
      title: 'no file',
      leave: () => Promise.resolve(),
      reason: 'its file could not be read: ENOENT',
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
      title: 'an empty file',
      leave: (filePath) => writeFile(filePath, ''),
      reason: 'its file has 0 bytes, not 1 to 52428800',
    },
    {
      title: 'another file than the proved one',
      leave: (filePath) => writeFile(filePath, 'the bytes of another program'),
      reason: 'its file is not the one the proof is of',
    },
  ])('answers why it takes no $title', async (testCase) =>
  {
    expect(await loadSpecProgram(testCase.leave)).toEqual({ success: false, error: testCase.reason });
  });
});
