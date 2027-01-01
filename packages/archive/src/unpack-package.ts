import { on } from 'node:events';
import { mkdir, open } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { Parser, ReadEntry } from 'tar';

import { toArchiveEntry } from './walk.ts';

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
    await file.writeFile(entry);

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

// The tar parser waits for an entry to drain before handing over the next. Await the write too, so even a run of empty
// files keeps just one file open. On a read error let a writer waiting for more bytes finish and close its file.
export const writePackageFiles = async (
  parser: Parser,
  folderPath: string,
  filePaths: Set<string>,
): Promise<void> =>
{
  const folders = new Set([folderPath]);
  const entries = on(parser, 'entry', { close: ['end'] }) as AsyncIterable<[ReadEntry]>;
  let current: ReadEntry | undefined;
  let failure: Error | undefined;

  parser.on('error', (error: Error) =>
  {
    failure = error;
    current?.end();
  });

  for await (const [entry] of entries)
  {
    // The parser can fail after handing over an entry but before this loop takes it.
    if (failure !== undefined)
    {
      throw failure;
    }

    current = entry;
    await writePackageEntry(entry, folderPath, filePaths, folders);
    current = undefined;
  }

  if (filePaths.size > 0)
  {
    throw new Error('The package ended before all its files were written.');
  }
};
