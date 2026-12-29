import type { BellResult } from '@rattlebell/contract/errors';

import { getFileName } from '@rattlebell/contract/file-name';
import { posix } from 'node:path';

import type { ForeignFile } from './package.ts';

import { formatShortList } from '../../lib/format-limited-list.ts';
import { quoteShortLine } from '../../resolve/foreign-text.ts';
import { refuseForeignManifest } from './package.ts';

const absolutePathExpression = /^(?:\/|[A-Za-z]:)/u;

// Without the parts that lead nowhere; empty for the folder it starts at.
const normalizePath = (path: string): string =>
{
  // The first dot keeps a path that starts with a slash relative, and the last one drops a slash at the end.
  const joined = posix.join('.', path, '.');

  return joined === '.' ? '' : joined;
};

// null for a path that names no file and no folder beside the file: one from the root of a disk, and one with a null byte,
// which Node.js throws on.
export const toForeignPath = (text: string): string | null =>
{
  const path = text.replaceAll('\\', '/');

  return absolutePathExpression.test(path) || path.includes('\0') ? null : normalizePath(path);
};

export const joinFolderPaths = (folderPath: string, innerPath: string): string =>
{
  return normalizePath(`${folderPath}/${innerPath}`);
};

export type CrateFolder = {
  crateName: string;
  // Relative to the folder of the file, and in it or below it; empty for that folder itself.
  folderPath: string;
};

export const refuseNoCrateHere = (file: ForeignFile, crates: [CrateFolder, ...CrateFolder[]]): BellResult<never> =>
{
  const fileName = getFileName(file.path);
  const fileFolderPath = file.path.slice(0, -fileName.length);
  const formatFolder = (crate: CrateFolder): string =>
  {
    return quoteShortLine(joinFolderPaths(fileFolderPath, crate.folderPath) || '.');
  };
  const crateList = formatShortList(crates.map((crate) =>
  {
    return `${quoteShortLine(crate.crateName)} in ${formatFolder(crate)}`;
  }));
  const [firstCrate] = crates;
  const firstDepth = firstCrate.folderPath === '' ? 0 : firstCrate.folderPath.split('/').length;

  return refuseForeignManifest({
    file: file.path,
    problem: `the current folder holds none of its crates, which are ${crateList}`,
    fix: `Run the command in the folder of the crate to import, such as \`bell init --from ${
      '../'.repeat(firstDepth)
    }${fileName}\` in ${formatFolder(firstCrate)}.`,
  });
};
