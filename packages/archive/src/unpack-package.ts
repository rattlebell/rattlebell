import { mkdir, open } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { entries } from 'tar/core';
import type { ReadEntry, TarInput } from 'tar/core';

import { tarReadOptions, toArchiveEntry } from './walk.ts';

const writePackageEntry = async (
  entry: ReadEntry,
  folderPath: string,
  filePaths: Set<string>,
  folders: Set<string>,
): Promise<void> =>
{
  const { kind, path } = toArchiveEntry(entry);

  if (kind !== 'file' || !filePaths.delete(path))
  {
    throw new Error('The entries of the package changed after inspection.');
  }

  const target = join(folderPath, path);
  const folder = dirname(target);

  if (!folders.has(folder))
  {
    await mkdir(folder, { recursive: true, mode: 0o755 });
    folders.add(folder);
  }

  const file = await open(target, 'wx', entry.mode ?? 0o644);

  try
  {
    await file.writeFile(entry.body);

    if (entry.mtime !== undefined)
    {
      await file.utimes(entry.atime ?? new Date(), entry.mtime);
    }
  }
  finally
  {
    await file.close();
  }
};

// Finish each write before requesting the next entry. This keeps only one file open even for a run of empty files.
export const writePackageFiles = async (
  input: TarInput,
  folderPath: string,
  filePaths: Set<string>,
): Promise<void> =>
{
  const folders = new Set([folderPath]);

  for await (const entry of entries(input, tarReadOptions))
  {
    await writePackageEntry(entry, folderPath, filePaths, folders);
  }

  if (filePaths.size > 0)
  {
    throw new Error('The package ended before all its files were written.');
  }
};
