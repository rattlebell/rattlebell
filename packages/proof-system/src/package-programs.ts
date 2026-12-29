import type { Dirent } from 'node:fs';

import type { PackageEntry } from './package-entries.ts';
import type { PackagePrograms, ProofProgram } from './proof-system.ts';

import { join } from 'node:path';

import { PACKAGE_LOCAL_NAME_MAX_LENGTH } from '@rattlebell/contract/limits';
import { programNameSchema } from '@rattlebell/contract/names';
import { findSourceLanguage } from '@rattlebell/contract/source-language';

import { buildEntryFault, formatEntryPath, listEntries, loadPackageEntries } from './package-entries.ts';
import { crateRootFileNames } from './proof-project.ts';
import { CODE_FOLDER_NAME } from './source-folders.ts';

// The programs of a package beside its root crate: each folder below bins/ is one, of the name of that folder.
export const PROGRAMS_FOLDER_NAME = 'bins';

export const noPackagePrograms: PackagePrograms = { found: [], faults: [] };

const findRootFileNames = async (programFolderPath: string): Promise<string[]> =>
{
  const programEntries = await listEntries(programFolderPath);

  if (!programEntries.some((entry) => entry.name === CODE_FOLDER_NAME && entry.isDirectory()))
  {
    return [];
  }

  const codeEntries = await listEntries(join(programFolderPath, CODE_FOLDER_NAME));

  return crateRootFileNames.program.filter((name) =>
  {
    return codeEntries.some((entry) => entry.name === name && entry.isFile());
  });
};

const readProgramFolder = async (
  packageFolderPath: string,
  folderName: string,
): Promise<PackageEntry<ProofProgram>> =>
{
  const folderPath = `${PROGRAMS_FOLDER_NAME}/${folderName}`;
  const folderText = formatEntryPath(folderPath);
  const name = programNameSchema.safeParse(folderName);

  if (!name.success)
  {
    return buildEntryFault(
      `the folder ${folderText} names no program: a name is lower-case letters and digits in segments joined by single underscores, at most ${PACKAGE_LOCAL_NAME_MAX_LENGTH} characters`,
    );
  }

  const [rootFileName, otherRootFileName] = await findRootFileNames(join(packageFolderPath, folderPath));

  if (rootFileName === undefined)
  {
    return buildEntryFault(
      `the folder ${folderText} holds no regular file at src/main.rt or src/main.rs, so it is no program`,
    );
  }

  if (otherRootFileName !== undefined)
  {
    return buildEntryFault(
      `the folder ${folderText} holds src/main.rt and src/main.rs, and a program has one root file`,
    );
  }

  return {
    kind: 'found',
    entry: { name: name.data, folderPath: folderPath, rootFilePath: `${CODE_FOLDER_NAME}/${rootFileName}` },
  };
};

const readProgramEntry = async (
  packageFolderPath: string,
  entry: Dirent,
): Promise<PackageEntry<ProofProgram> | null> =>
{
  if (entry.isDirectory())
  {
    return readProgramFolder(packageFolderPath, entry.name);
  }

  const pathText = formatEntryPath(`${PROGRAMS_FOLDER_NAME}/${entry.name}`);

  return findSourceLanguage(entry.name) === 'rattle'
    ? buildEntryFault(
      `${pathText} belongs to no program, since each one is a folder, such as bins/serve with src/main.rt`,
    )
    : null;
};

// Reads the names of the files alone. An error of the file system is thrown as it is.
export const loadPackagePrograms = async (packageFolderPath: string): Promise<PackagePrograms> =>
{
  return loadPackageEntries({
    packageFolderPath: packageFolderPath,
    folderName: PROGRAMS_FOLDER_NAME,
    linkClause: 'no build and no proof follows one',
    readEntry: (entry) => readProgramEntry(packageFolderPath, entry),
  });
};
