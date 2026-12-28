import type { SourceLanguage } from '@rattlebell/contract/source-language';
import type { Dirent } from 'node:fs';

import { readdir } from 'node:fs/promises';
import { join, posix } from 'node:path';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { findSourceLanguage } from '@rattlebell/contract/source-language';

import { loadFolderEntries } from './package-entries.ts';
import { PROGRAMS_FOLDER_NAME } from './package-programs.ts';
import { sourceFolderNames } from './source-folders.ts';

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
const findEntryPaths = async (
  rootFolderPath: string,
  relativeFolderPath: string,
  isSearchedEntry: EntryPredicate,
): Promise<string[]> =>
{
  const entries = await readdir(join(rootFolderPath, relativeFolderPath), { withFileTypes: true });
  const entryPaths: string[] = [];

  for (const entry of entries)
  {
    const relativePath = `${relativeFolderPath}/${entry.name}`;

    if (isSearchedEntry(entry))
    {
      entryPaths.push(relativePath);
    }

    if (entry.isDirectory() && !entry.name.startsWith('.'))
    {
      entryPaths.push(...await findEntryPaths(rootFolderPath, relativePath, isSearchedEntry));
    }
  }

  return entryPaths;
};

// The searched entries at any depth below the named folders that folderPath holds, each relative to it.
const findFolderEntryPaths = async (
  folderPath: string,
  folderNames: string[],
  isSearchedEntry: EntryPredicate,
): Promise<string[]> =>
{
  const heldFolderNames = await listFolderNames(folderPath);
  const entryPaths: string[] = [];

  for (const folderName of heldFolderNames.filter((name) => folderNames.includes(name)))
  {
    entryPaths.push(...await findEntryPaths(folderPath, folderName, isSearchedEntry));
  }

  return entryPaths;
};

export const findFolderFilePaths = async (folderPath: string, folderNames: string[]): Promise<string[]> =>
{
  return findFolderEntryPaths(folderPath, folderNames, (entry) => entry.isFile());
};

// Without a link whose own name starts with a dot.
export const findFolderLinkPaths = async (folderPath: string, folderNames: string[]): Promise<string[]> =>
{
  return findFolderEntryPaths(
    folderPath,
    folderNames,
    (entry) => entry.isSymbolicLink() && !entry.name.startsWith('.'),
  );
};

// The files of any kind in the folders of one package, or of one program below bins/, that hold its sources, each
// relative to that package or program.
export const findSourceFolderFilePaths = async (folderPath: string): Promise<string[]> =>
{
  return findFolderFilePaths(folderPath, sourceFolderNames);
};

export type PackageSource = {
  // Relative to the package, with forward slashes.
  path: string;
  language: SourceLanguage;
};

// null for a file whose name starts with a dot, such as a draft, which a build and a pack leave out too.
const findPackageSource = (filePath: string): PackageSource | null =>
{
  const language = posix.basename(filePath).startsWith('.') ? null : findSourceLanguage(filePath);

  return language === null ? null : { path: filePath, language: language };
};

// The files of a package and of its programs in a language of Rattle, in the order of their paths.
export const loadPackageSources = async (packageFolderPath: string): Promise<PackageSource[]> =>
{
  const filePaths = await findSourceFolderFilePaths(packageFolderPath);
  const programEntries = await loadFolderEntries(packageFolderPath, PROGRAMS_FOLDER_NAME);
  // Each folder counts, also one no build takes as a program.
  const programFolders = programEntries === 'linked' ? [] : programEntries.filter((entry) => entry.isDirectory());

  for (const programFolder of programFolders)
  {
    const programFolderPath = `${PROGRAMS_FOLDER_NAME}/${programFolder.name}`;
    const programFilePaths = await findSourceFolderFilePaths(join(packageFolderPath, programFolderPath));

    filePaths.push(...programFilePaths.map((filePath) => `${programFolderPath}/${filePath}`));
  }

  return filePaths
    .toSorted(compareCodeUnits)
    .map(findPackageSource)
    .filter((source) => source !== null);
};
