import type { BellError } from '@rattlebell/contract/errors';

import type { ForeignFile } from './foreign-package.ts';

import { quoteShortLine } from '../resolve/foreign-text.ts';
import { getForeignFileName } from './foreign-documents.ts';
import { formatCrateList } from './foreign-names.ts';
import { buildInvalidForeignManifestError } from './foreign-package.ts';

const absolutePathExpression = /^(?:\/|[A-Za-z]:)/u;

// Without the parts that lead nowhere; empty for the folder it starts at.
const normalizeFolderPath = (path: string): string =>
{
  const parts: string[] = [];

  for (const part of path.split('/'))
  {
    if (part === '' || part === '.')
    {
      continue;
    }

    if (part === '..' && parts.length > 0 && parts.at(-1) !== '..')
    {
      parts.pop();
    }
    else
    {
      parts.push(part);
    }
  }

  return parts.join('/');
};

// null for a path from the root of a disk, which names no folder beside the file.
export const toForeignFolderPath = (text: string): string | null =>
{
  const path = text.replaceAll('\\', '/');

  return absolutePathExpression.test(path) ? null : normalizeFolderPath(path);
};

export const joinFolderPaths = (folderPath: string, innerPath: string): string =>
{
  return normalizeFolderPath(`${folderPath}/${innerPath}`);
};

export type CrateFolder = {
  crateName: string;
  // Relative to the folder of the file, and in it or below it; empty for that folder itself.
  folderPath: string;
};

export const buildNoCrateHereError = (file: ForeignFile, crates: [CrateFolder, ...CrateFolder[]]): BellError =>
{
  const fileName = getForeignFileName(file);
  const fileFolderPath = file.path.slice(0, -fileName.length);
  const formatFolder = (crate: CrateFolder): string =>
  {
    return quoteShortLine(joinFolderPaths(fileFolderPath, crate.folderPath) || '.');
  };
  const crateList = formatCrateList(crates.map((crate) =>
  {
    return `${quoteShortLine(crate.crateName)} in ${formatFolder(crate)}`;
  }));
  const [firstCrate] = crates;
  const firstDepth = firstCrate.folderPath === '' ? 0 : firstCrate.folderPath.split('/').length;

  return buildInvalidForeignManifestError({
    file: file.path,
    problem: `the current folder holds none of its crates, which are ${crateList}`,
    fix: `Run the command in the folder of the crate to import, such as \`bell init --from ${
      '../'.repeat(firstDepth)
    }${fileName}\` in ${formatFolder(firstCrate)}.`,
  });
};
