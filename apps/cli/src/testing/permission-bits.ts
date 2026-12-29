import { lstat, stat } from 'node:fs/promises';

export const loadPermissionBits = async (path: string): Promise<number> =>
{
  return (await stat(path)).mode & 0o777;
};

export const findWritableEntryPaths = async (entryPaths: string[]): Promise<string[]> =>
{
  const writableEntryPaths: string[] = [];

  for (const entryPath of entryPaths)
  {
    const stats = await lstat(entryPath);
    // The mode of a folder says nothing on Windows, which takes the write right from files alone.
    const hasWriteRight = process.platform !== 'win32' || !stats.isDirectory();

    if (hasWriteRight && (stats.mode & 0o222) !== 0)
    {
      writableEntryPaths.push(entryPath);
    }
  }

  return writableEntryPaths;
};
