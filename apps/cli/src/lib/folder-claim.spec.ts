import { mkdir, readdir, utimes, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { EntryOwner } from './entry-owner.ts';

import { getSpecValue } from '../testing/bell-result.ts';
import { DEAD_PID } from '../testing/dead-process.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { buildOwnedNamePrefix, loadCurrentEntryOwner } from './entry-owner.ts';
import { deleteLeftoverFile } from './file-system.ts';
import { claimFolder } from './folder-claim.ts';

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

describe('claimFolder', () =>
{
  it('takes a free folder, holds off a second call of the process, and takes it again once the claim is gone', async () =>
  {
    const { parentFolderPath, folderPath } = await createSpecFolder();
    const first = getSpecValue(await claimFolder(folderPath));

    expect(first.kind).toBe('taken');
    expect(getSpecValue(await claimFolder(folderPath))).toEqual({
      kind: 'held',
      claimFilePath: first.claimFilePath,
      pid: process.pid,
    });
    expect((await readdir(parentFolderPath)).toSorted()).toEqual(['build', basename(first.claimFilePath)]);

    await deleteLeftoverFile(first.claimFilePath);

    expect(await readdir(parentFolderPath)).toEqual(['build']);
    expect(getSpecValue(await claimFolder(folderPath)).kind).toBe('taken');
  });

  it('never lets two calls that start together both take the folder', async () =>
  {
    const { folderPath } = await createSpecFolder();
    const claims = await Promise.all([claimFolder(folderPath), claimFolder(folderPath), claimFolder(folderPath)]);
    const takenCount = claims.filter((claim) => getSpecValue(claim).kind === 'taken').length;

    expect(takenCount).toBeLessThanOrEqual(1);
  });

  it.each([
    { title: 'a dead process', owner: { ...ownOwner, pid: DEAD_PID }, ageMs: 0 },
    { title: 'an earlier process under the pid of this one', owner: { ...ownOwner, startMs: 1 }, ageMs: 0 },
    { title: 'another host that is a week old', owner: foreignOwner, ageMs: EIGHT_DAYS_MS },
  ])('deletes the claim of $title and takes the folder', async (testCase) =>
  {
    const { parentFolderPath, folderPath } = await createSpecFolder();

    await createSpecClaim({ parentFolderPath: parentFolderPath, owner: testCase.owner, ageMs: testCase.ageMs });

    const claim = getSpecValue(await claimFolder(folderPath));

    expect(claim.kind).toBe('taken');
    expect((await readdir(parentFolderPath)).toSorted()).toEqual(['build', basename(claim.claimFilePath)]);
  });

  it.each([
    // The process that started this one runs as long as this one does.
    { title: 'a living process', owner: { ...ownOwner, pid: process.ppid }, pid: process.ppid },
    { title: 'another host', owner: foreignOwner, pid: null },
  ])('is held off by the claim of $title, which stays alone', async (testCase) =>
  {
    const { parentFolderPath, folderPath } = await createSpecFolder();
    const claimFilePath = await createSpecClaim({
      parentFolderPath: parentFolderPath,
      owner: testCase.owner,
      ageMs: 0,
    });

    expect(getSpecValue(await claimFolder(folderPath))).toEqual({
      kind: 'held',
      claimFilePath: claimFilePath,
      pid: testCase.pid,
    });
    expect((await readdir(parentFolderPath)).toSorted()).toEqual(['build', basename(claimFilePath)]);
  });

  it('passes over the claim of another folder and a file that is no claim', async () =>
  {
    const { parentFolderPath, folderPath } = await createSpecFolder();
    const otherFolderPath = join(parentFolderPath, 'prove');

    await mkdir(otherFolderPath);
    getSpecValue(await claimFolder(otherFolderPath));
    await writeFile(join(parentFolderPath, 'build.claim-of-nobody'), '');

    expect(getSpecValue(await claimFolder(folderPath)).kind).toBe('taken');
  });
});
