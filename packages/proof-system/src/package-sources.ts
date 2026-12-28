import type { SourceLanguage } from '@rattlebell/contract/source-language';
import type { Dirent } from 'node:fs';

import { copyFile, mkdir, readdir } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { findSourceLanguage } from '@rattlebell/contract/source-language';

import { loadProgramEntries } from './package-programs.ts';
import { PROGRAMS_FOLDER_NAME, sourceFolderNames } from './source-folders.ts';

// Every function here reads an entry as it stands, so a link is neither a file nor a folder and never followed, and
// throws an error of the file system as it is.

const listFolderNames = async (folderPath: string): Promise<string[]> =>
{
  const entries: Dirent[] = await readdir(folderPath, { withFileTypes: true });

  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
};

// The paths of the files below the folder, each relative to rootFolderPath, with forward slashes. A folder whose name
// starts with a dot holds no source and is not even listed, because another command can write to it meanwhile, as to the
// .rattlebell of a project.
const findFilePaths = async (rootFolderPath: string, relativeFolderPath: string): Promise<string[]> =>
{
  const entries = await readdir(join(rootFolderPath, relativeFolderPath), { withFileTypes: true });
  const filePaths: string[] = [];

  for (const entry of entries)
  {
    const relativePath = `${relativeFolderPath}/${entry.name}`;

    if (entry.isFile())
    {
      filePaths.push(relativePath);
    }

    if (entry.isDirectory() && !entry.name.startsWith('.'))
    {
      filePaths.push(...await findFilePaths(rootFolderPath, relativePath));
    }
  }

  return filePaths;
};

// The files of any kind in the folders of one package, or of one program below bins/, that hold its sources, each
// relative to that package or program.
export const findSourceFolderFilePaths = async (folderPath: string): Promise<string[]> =>
{
  const folderNames = await listFolderNames(folderPath);
  const filePaths: string[] = [];

  for (const folderName of folderNames.filter((name) => sourceFolderNames.includes(name)))
  {
    filePaths.push(...await findFilePaths(folderPath, folderName));
  }

  return filePaths;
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

// The files of any kind in the source folders of a package and of its programs, in the order of their paths, each relative
// to the package.
export const findPackageFilePaths = async (packageFolderPath: string): Promise<string[]> =>
{
  const filePaths = await findSourceFolderFilePaths(packageFolderPath);
  const programEntries = await loadProgramEntries(packageFolderPath);
  // Each folder counts, also one no build takes as a program.
  const programFolders = programEntries === 'linked' ? [] : programEntries.filter((entry) => entry.isDirectory());

  for (const programFolder of programFolders)
  {
    const programFolderPath = `${PROGRAMS_FOLDER_NAME}/${programFolder.name}`;
    const programFilePaths = await findSourceFolderFilePaths(join(packageFolderPath, programFolderPath));

    filePaths.push(...programFilePaths.map((filePath) => `${programFolderPath}/${filePath}`));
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
