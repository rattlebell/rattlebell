import type { SourceLanguage } from '@rattlebell/contract/source-language';
import type { Dirent } from 'node:fs';

import { copyFile, mkdir, readdir } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { findSourceLanguage } from '@rattlebell/contract/source-language';

import { loadFolderEntries } from './package-entries.ts';
import { INTERNAL_CRATES_FOLDER_NAME, PROGRAMS_FOLDER_NAME, sourceFolderNames } from './source-folders.ts';

// Every function here reads an entry as it stands, so a link is neither a file nor a folder and never followed, and
// throws an error of the file system as it is.

const listFolderNames = async (folderPath: string): Promise<string[]> =>
{
  const entries: Dirent[] = await readdir(folderPath, { withFileTypes: true });

  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
};

type EntryPredicate = (entry: Dirent) => boolean;

// The paths of the searched entries below the folder, each relative to rootFolderPath, with forward slashes. A folder
// whose name starts with a dot holds no source and is not even listed, because another command can write to it meanwhile,
// as to the .rattlebell of a project.
const findEntryPaths = async (params: {
  rootFolderPath: string;
  relativeFolderPath: string;
  isSearchedEntry: EntryPredicate;
}): Promise<string[]> =>
{
  const entries = await readdir(join(params.rootFolderPath, params.relativeFolderPath), { withFileTypes: true });
  const entryPaths: string[] = [];

  for (const entry of entries)
  {
    const relativePath = `${params.relativeFolderPath}/${entry.name}`;

    if (params.isSearchedEntry(entry))
    {
      entryPaths.push(relativePath);
    }

    if (entry.isDirectory() && !entry.name.startsWith('.'))
    {
      const nestedEntryPaths = await findEntryPaths({
        rootFolderPath: params.rootFolderPath,
        relativeFolderPath: relativePath,
        isSearchedEntry: params.isSearchedEntry,
      });

      entryPaths.push(...nestedEntryPaths);
    }
  }

  return entryPaths;
};

// The searched entries at any depth below the named folders that folderPath holds, each relative to it.
const findFolderEntryPaths = async (params: {
  folderPath: string;
  folderNames: string[];
  isSearchedEntry: EntryPredicate;
}): Promise<string[]> =>
{
  const heldFolderNames = await listFolderNames(params.folderPath);
  const entryPaths: string[] = [];

  for (const folderName of heldFolderNames.filter((name) => params.folderNames.includes(name)))
  {
    const folderEntryPaths = await findEntryPaths({
      rootFolderPath: params.folderPath,
      relativeFolderPath: folderName,
      isSearchedEntry: params.isSearchedEntry,
    });

    entryPaths.push(...folderEntryPaths);
  }

  return entryPaths;
};

export const findFolderFilePaths = async (folderPath: string, folderNames: string[]): Promise<string[]> =>
{
  return findFolderEntryPaths({
    folderPath: folderPath,
    folderNames: folderNames,
    isSearchedEntry: (entry) => entry.isFile(),
  });
};

// Without a link whose own name starts with a dot.
export const findFolderLinkPaths = async (folderPath: string, folderNames: string[]): Promise<string[]> =>
{
  return findFolderEntryPaths({
    folderPath: folderPath,
    folderNames: folderNames,
    isSearchedEntry: (entry) => entry.isSymbolicLink() && !entry.name.startsWith('.'),
  });
};

// The files of any kind in the folders of one package, or of one crate below its bins/ or crates/, that hold its sources,
// each relative to that package or crate. A folder with a rattlebell.json of its own stays in, although a pack leaves it
// out: an archive can hold one all the same, and a contract left out here would read as proved.
export const findSourceFolderFilePaths = async (folderPath: string): Promise<string[]> =>
{
  return findFolderFilePaths(folderPath, sourceFolderNames);
};

export type PackageSource = {
  // Relative to the package, with forward slashes.
  path: string;
  language: SourceLanguage;
};

export type SourceFile = PackageSource & {
  content: Uint8Array;
};

// null for a file whose name starts with a dot, such as a draft, which a build and a pack leave out too.
const findPackageSource = (filePath: string): PackageSource | null =>
{
  const language = posix.basename(filePath).startsWith('.') ? null : findSourceLanguage(filePath);

  return language === null ? null : { path: filePath, language: language };
};

// The folders below bins/ and crates/ of the package, each relative to it, also one no build takes as a crate, but none
// with a rattlebell.json of its own.
const findCrateFolderPaths = async (packageFolderPath: string): Promise<string[]> =>
{
  const cratePaths: string[] = [];

  for (const folderName of [PROGRAMS_FOLDER_NAME, INTERNAL_CRATES_FOLDER_NAME])
  {
    const entries = await loadFolderEntries(packageFolderPath, folderName);
    const folders = typeof entries === 'string' ? [] : entries.filter((entry) => entry.kind === 'folder');

    cratePaths.push(...folders.map((folder) => folder.path));
  }

  return cratePaths;
};

// The files of any kind in the source folders of a package, of its programs, and of its internal crates, in the order of
// their paths, each relative to the package.
export const findPackageFilePaths = async (packageFolderPath: string): Promise<string[]> =>
{
  const filePaths = await findSourceFolderFilePaths(packageFolderPath);

  for (const crateFolderPath of await findCrateFolderPaths(packageFolderPath))
  {
    const crateFilePaths = await findSourceFolderFilePaths(join(packageFolderPath, crateFolderPath));

    filePaths.push(...crateFilePaths.map((filePath) => `${crateFolderPath}/${filePath}`));
  }

  return filePaths.toSorted(compareCodeUnits);
};

// Those of them in a language of Rattle.
export const loadPackageSources = async (packageFolderPath: string): Promise<PackageSource[]> =>
{
  const filePaths = await findPackageFilePaths(packageFolderPath);

  return filePaths.map(findPackageSource).filter((source) => source !== null);
};

// Copies the files at the paths, each to the same path below the other folder, and makes the folders they need.
export const copyPackageFiles = async (params: {
  fromFolderPath: string;
  toFolderPath: string;
  filePaths: string[];
}): Promise<void> =>
{
  for (const filePath of params.filePaths)
  {
    const targetPath = join(params.toFolderPath, filePath);

    await mkdir(dirname(targetPath), { recursive: true });
    await copyFile(join(params.fromFolderPath, filePath), targetPath);
  }
};
