import type { Dirent } from 'node:fs';

import { readdir, readFile, readlink } from 'node:fs/promises';
import { join } from 'node:path';

const loadEntryText = async (entry: Dirent): Promise<string> =>
{
  const path = join(entry.parentPath, entry.name);

  if (entry.isSymbolicLink())
  {
    return `link to ${await readlink(path)}`;
  }

  return entry.isDirectory() ? 'folder' : `file ${await readFile(path, 'base64')}`;
};

// What stands at each path below the folder, a hidden one too, so a spec sees any change of a byte, a name, or a link.
export const loadSpecFolderContents = async (folderPath: string): Promise<Record<string, string>> =>
{
  const entries = await readdir(folderPath, { withFileTypes: true, recursive: true });
  const contents = await Promise.all(entries.map(async (entry) =>
  {
    return [join(entry.parentPath, entry.name), await loadEntryText(entry)] as const;
  }));

  return Object.fromEntries(contents);
};
