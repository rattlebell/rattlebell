import type { FileHandle } from 'node:fs/promises';

import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { attemptSystemCall } from '@rattlebell/contract/system-call';

export const PARTIAL_DOWNLOAD_PREFIX = '.partial-';

const partialFolder = (target: string): string =>
{
  return join(dirname(target), PARTIAL_DOWNLOAD_PREFIX + basename(target));
};

export const PARTIAL_DOWNLOAD_FILE = 'archive';

export type SavedPrefix = {
  file: FileHandle;
  sizeBytes: number;
};

// Keep an open handle for this command. A concurrent download can remove the name or replace
// the file while the registry answers, without changing the bytes we asked it to continue.
export const openSavedPrefix = async (target: string, sizeBytes: number): Promise<SavedPrefix | null> =>
{
  const folder = partialFolder(target);
  const path = join(folder, PARTIAL_DOWNLOAD_FILE);

  const opened = await attemptSystemCall(async () =>
  {
    if (!(await lstat(folder)).isDirectory() || !(await lstat(path)).isFile())
    {
      return null;
    }

    return open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  });

  if (!opened.success || opened.value === null)
  {
    return null;
  }

  const file = opened.value;
  const stats = await attemptSystemCall(() => file.stat());

  if (!stats.success || !stats.value.isFile() || stats.value.size === 0 || stats.value.size >= sizeBytes)
  {
    await file.close();
    return null;
  }

  return { file: file, sizeBytes: stats.value.size };
};

// Another command can read the closed file whole or miss it. Failure to save it never changes
// the download error. A later command still checks every byte against the locked integrity.
export const savePrefix = async (target: string, archiveFile: string, sizeBytes: number): Promise<void> =>
{
  const folder = partialFolder(target);
  const path = join(folder, PARTIAL_DOWNLOAD_FILE);

  await attemptSystemCall(async () =>
  {
    const saved = await lstat(archiveFile);

    if (saved.size === 0 || saved.size >= sizeBytes || (await attemptSystemCall(() => lstat(target))).success)
    {
      return;
    }

    await mkdir(folder, { recursive: true, mode: 0o700 });
    if (!(await lstat(folder)).isDirectory())
    {
      return;
    }

    const prior = await attemptSystemCall(() => lstat(path));

    if (prior.success && (!prior.value.isFile() || prior.value.size >= saved.size))
    {
      return;
    }

    if ((await attemptSystemCall(() => rename(archiveFile, path))).success)
    {
      return;
    }

    // Windows replaces no file that is open, and this command or another may still read the shorter part. It does move
    // one, so the shorter part goes to the work folder of the archive, and back where the longer one cannot take its place.
    const setAside = `${archiveFile}-before`;
    await rename(path, setAside);

    if (!(await attemptSystemCall(() => rename(archiveFile, path))).success)
    {
      await rename(setAside, path);
    }
  });
};

// A whole installation supersedes any saved part. A rejected one only rules out this particular
// file. Another command may have replaced it since we asked for the rest.
export const discardPrefix = async (target: string, rejected?: SavedPrefix): Promise<void> =>
{
  const folder = partialFolder(target);
  const path = join(folder, PARTIAL_DOWNLOAD_FILE);

  await attemptSystemCall(async () =>
  {
    if (!(await lstat(folder)).isDirectory())
    {
      return;
    }

    if (rejected !== undefined)
    {
      const current = await lstat(path);
      const opened = await rejected.file.stat();

      if (current.ino !== opened.ino || current.dev !== opened.dev)
      {
        return;
      }
    }

    await unlink(path);
    await rmdir(folder);
  });
};
