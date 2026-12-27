import { mkdir, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { EntryOwner } from './entry-owner.ts';

import { getSpecValue } from '../testing/bell-result.ts';
import { DEAD_PID } from '../testing/dead-process.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { buildOwnedNamePrefix, loadCurrentEntryOwner } from './entry-owner.ts';
import { formatClaimHolder, runInClaimedFolder } from './folder-claim.ts';

const EIGHT_DAYS_MS = 8 * 24 * 60 * 60 * 1000;

const ownOwner = getSpecValue(await loadCurrentEntryOwner());
const foreignOwner: EntryOwner = {
  ownerHash: ownOwner.ownerHash === 'f'.repeat(12) ? 'e'.repeat(12) : 'f'.repeat(12),
  pid: DEAD_PID,
  startMs: 1,
};

type SpecFolder = {
  parentFolderPath: string;
  folderPath: string;
};

const createSpecFolder = async (): Promise<SpecFolder> =>
{
  const parentFolderPath = await createTemporaryFolder();
  const folderPath = join(parentFolderPath, 'build');

  await mkdir(folderPath);

  return { parentFolderPath: parentFolderPath, folderPath: folderPath };
};

const createSpecClaim = async (params: {
  parentFolderPath: string;
  owner: EntryOwner;
  ageMs: number;
}): Promise<string> =>
{
  const claimFilePath = join(params.parentFolderPath, `${buildOwnedNamePrefix('build.claim-', params.owner)}aaaaaa`);
  const time = new Date(Date.now() - params.ageMs);

  await writeFile(claimFilePath, '');
  await utimes(claimFilePath, time, time);

  return claimFilePath;
};

const buildHeldError = (holder: { claimFilePath: string; pid: number | null; }): BellError =>
{
  return { code: 'project-busy', message: `held by ${holder.pid}`, fix: holder.claimFilePath };
};

const runClaimed = <T>(folderPath: string, run: () => Promise<BellResult<T>>): Promise<BellResult<T>> =>
{
  return runInClaimedFolder({ folderPath: folderPath, buildHeldError: buildHeldError, run: run });
};

describe('formatClaimHolder', () =>
{
  it('names the process, and says where a holder without one runs', () =>
  {
    expect(formatClaimHolder(1234)).toBe('the process 1234');
    expect(formatClaimHolder(null)).toBe('on another host or in another container');
  });
});

describe('runInClaimedFolder', () =>
{
  it('holds off a second run of the process, and takes the folder again once the first has ended', async () =>
  {
    const { parentFolderPath, folderPath } = await createSpecFolder();
    const secondRun = vi.fn(() => Promise.resolve({ success: true as const, value: 'second' }));

    const first = await runClaimed(folderPath, async () =>
    {
      const names = (await readdir(parentFolderPath)).toSorted();

      expect(names).toEqual(['build', expect.stringMatching(/^build\.claim-/u)]);
      expect(await runClaimed(folderPath, secondRun)).toEqual({
        success: false,
        error: {
          code: 'project-busy',
          message: `held by ${process.pid}`,
          fix: join(parentFolderPath, names[1] ?? ''),
        },
      });
      expect((await readdir(parentFolderPath)).toSorted()).toEqual(names);

      return { success: true, value: 'first' };
    });

    expect(first).toEqual({ success: true, value: 'first' });
    expect(secondRun).not.toHaveBeenCalled();
    expect(await readdir(parentFolderPath)).toEqual(['build']);
    expect(await runClaimed(folderPath, secondRun)).toEqual({ success: true, value: 'second' });
  });

  it('gives the folder back after a run that fails and after one that throws', async () =>
  {
    const { parentFolderPath, folderPath } = await createSpecFolder();
    const failure = {
      success: false as const,
      error: { code: 'build-failed' as const, message: 'failed', fix: 'fix' },
    };

    expect(await runClaimed(folderPath, () => Promise.resolve(failure))).toEqual(failure);
    expect(await readdir(parentFolderPath)).toEqual(['build']);

    await expect(runClaimed(folderPath, () => Promise.reject(new Error('a bug')))).rejects.toThrow('a bug');
    expect(await readdir(parentFolderPath)).toEqual(['build']);
  });

  it('never runs two calls that start together at one time', async () =>
  {
    const { folderPath } = await createSpecFolder();
    let runningCount = 0;
    let maxRunningCount = 0;
    const run = async (): Promise<BellResult<null>> =>
    {
      runningCount += 1;
      maxRunningCount = Math.max(maxRunningCount, runningCount);
      await readdir(folderPath);
      runningCount -= 1;

      return { success: true, value: null };
    };

    await Promise.all([runClaimed(folderPath, run), runClaimed(folderPath, run), runClaimed(folderPath, run)]);

    expect(maxRunningCount).toBeLessThanOrEqual(1);
  });

  it.each([
    { title: 'a dead process', owner: { ...ownOwner, pid: DEAD_PID }, ageMs: 0 },
    { title: 'an earlier process under the pid of this one', owner: { ...ownOwner, startMs: 1 }, ageMs: 0 },
    { title: 'another host that is a week old', owner: foreignOwner, ageMs: EIGHT_DAYS_MS },
  ])('deletes the claim of $title and runs', async (testCase) =>
  {
    const { parentFolderPath, folderPath } = await createSpecFolder();
    const claimFilePath = await createSpecClaim({
      parentFolderPath: parentFolderPath,
      owner: testCase.owner,
      ageMs: testCase.ageMs,
    });

    const names = getSpecValue(
      await runClaimed(folderPath, async () => ({ success: true, value: await readdir(parentFolderPath) })),
    );

    expect(names).toHaveLength(2);
    expect(names).not.toContain(basename(claimFilePath));
  });

  it.each([
    // The process that started this one runs as long as this one does.
    { title: 'a living process', owner: { ...ownOwner, pid: process.ppid }, pid: process.ppid },
    { title: 'another host', owner: foreignOwner, pid: null },
  ])('is held off by the claim of $title, which stays alone', async (testCase) =>
  {
    const { parentFolderPath, folderPath } = await createSpecFolder();
    const run = vi.fn(() => Promise.resolve({ success: true as const, value: null }));
    const claimFilePath = await createSpecClaim({
      parentFolderPath: parentFolderPath,
      owner: testCase.owner,
      ageMs: 0,
    });

    expect(await runClaimed(folderPath, run)).toEqual({
      success: false,
      error: { code: 'project-busy', message: `held by ${testCase.pid}`, fix: claimFilePath },
    });
    expect(run).not.toHaveBeenCalled();
    expect((await readdir(parentFolderPath)).toSorted()).toEqual(['build', basename(claimFilePath)]);
  });

  it('passes over the claim of another folder and a file that is no claim', async () =>
  {
    const { parentFolderPath, folderPath } = await createSpecFolder();
    const otherFolderPath = join(parentFolderPath, 'prove');

    await mkdir(otherFolderPath);
    await writeFile(join(parentFolderPath, 'build.claim-of-nobody'), '');

    const outcome = await runClaimed(otherFolderPath, () =>
    {
      return runClaimed(folderPath, () => Promise.resolve({ success: true, value: 'ran' }));
    });

    expect(outcome).toEqual({ success: true, value: 'ran' });
  });

  it('answers the error of the file system for a folder whose parent is gone, and never runs', async () =>
  {
    const { parentFolderPath, folderPath } = await createSpecFolder();
    const run = vi.fn(() => Promise.resolve({ success: true as const, value: null }));

    await rm(parentFolderPath, { recursive: true });

    expect(await runClaimed(folderPath, run)).toMatchObject({ success: false, error: { code: 'file-system-failed' } });
    expect(run).not.toHaveBeenCalled();
  });
});
