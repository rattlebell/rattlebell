import type { SourceLanguage } from '@rattlebell/contract/source-language';
import type { Dirent } from 'node:fs';

import { readdir } from 'node:fs/promises';
import { join, posix } from 'node:path';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { findSourceLanguage } from '@rattlebell/contract/source-language';

import { PROGRAMS_FOLDER_NAME } from './package-programs.ts';
import { sourceFolderNames } from './source-folders.ts';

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

// Each folder directly below bins/ counts, also one no build takes as a program.
const listProgramFolderPaths = async (packageFolderPath: string): Promise<string[]> =>
{
  const packageFolderNames = await listFolderNames(packageFolderPath);

  if (!packageFolderNames.includes(PROGRAMS_FOLDER_NAME))
  {
    return [];
  }

  const programFolderNames = await listFolderNames(join(packageFolderPath, PROGRAMS_FOLDER_NAME));

  return programFolderNames
    .filter((name) => !name.startsWith('.'))
    .map((name) => `${PROGRAMS_FOLDER_NAME}/${name}`);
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

  for (const programFolderPath of await listProgramFolderPaths(packageFolderPath))
  {
    const programFilePaths = await findSourceFolderFilePaths(join(packageFolderPath, programFolderPath));

    filePaths.push(...programFilePaths.map((filePath) => `${programFolderPath}/${filePath}`));
  }

  return filePaths
    .toSorted(compareCodeUnits)
    .map(findPackageSource)
    .filter((source) => source !== null);
};
