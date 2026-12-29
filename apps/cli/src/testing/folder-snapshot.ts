import { lstat, readdir, readFile, readlink } from 'node:fs/promises';
import { join } from 'node:path';

const describeEntry = async (path: string): Promise<string> =>
{
  const stats = await lstat(path);
  const facts = `${stats.mode.toString(8)} ${stats.ino} ${stats.mtimeMs} ${stats.ctimeMs}`;

  if (stats.isSymbolicLink())
  {
    return `${facts} -> ${await readlink(path)}`;
  }

  return stats.isFile() ? `${facts} ${await readFile(path, 'base64')}` : facts;
};

// Every entry below the folder, the folder included, with what a write, a move, or a new right would change of it.
export const loadFolderSnapshot = async (folderPath: string): Promise<Record<string, string>> =>
{
  const names = await readdir(folderPath, { recursive: true });
  const entries = await Promise.all(['.', ...names.toSorted()].map(async (name): Promise<[string, string]> =>
  {
    return [name, await describeEntry(join(folderPath, name))];
  }));

  return Object.fromEntries(entries);
};
