import type { Dirent } from 'node:fs';

import type { PackagePrograms, ProofProgram } from './proof-system.ts';

import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { formatAsciiJsonString } from '@rattlebell/archive/rules';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { PACKAGE_LOCAL_NAME_MAX_LENGTH } from '@rattlebell/contract/limits';
import { programNameSchema } from '@rattlebell/contract/names';
import { findSourceLanguage } from '@rattlebell/contract/source-language';

import { crateRootFileNames } from './proof-project.ts';
import { CODE_FOLDER_NAME } from './source-folders.ts';

// The programs of a package beside its root crate: each folder below bins/ is one, of the name of that folder.
export const PROGRAMS_FOLDER_NAME = 'bins';

export const noPackagePrograms: PackagePrograms = { found: [], faults: [] };

type FoundEntryProgram = {
  kind: 'program';
  program: ProofProgram;
};

type FoundEntryFault = {
  kind: 'fault';
  fault: string;
};

type FoundEntry = FoundEntryProgram | FoundEntryFault;

const buildFault = (fault: string): FoundEntryFault =>
{
  return { kind: 'fault', fault: fault };
};

const listEntries = (folderPath: string): Promise<Dirent[]> =>
{
  return readdir(folderPath, { withFileTypes: true });
};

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

const readProgramFolder = async (packageFolderPath: string, folderName: string): Promise<FoundEntry> =>
{
  const folderPath = `${PROGRAMS_FOLDER_NAME}/${folderName}`;
  const folderText = formatAsciiJsonString(folderPath);
  const name = programNameSchema.safeParse(folderName);

  if (!name.success)
  {
    return buildFault(
      `the folder ${folderText} names no program: a name is lower-case letters and digits in segments joined by single underscores, at most ${PACKAGE_LOCAL_NAME_MAX_LENGTH} characters`,
    );
  }

  const [rootFileName, otherRootFileName] = await findRootFileNames(join(packageFolderPath, folderPath));

  if (rootFileName === undefined)
  {
    return buildFault(
      `the folder ${folderText} holds no regular file at src/main.rt or src/main.rs, so it is no program`,
    );
  }

  if (otherRootFileName !== undefined)
  {
    return buildFault(`the folder ${folderText} holds src/main.rt and src/main.rs, and a program has one root file`);
  }

  return {
    kind: 'program',
    program: { name: name.data, folderPath: folderPath, rootFilePath: `${CODE_FOLDER_NAME}/${rootFileName}` },
  };
};

// null for an entry that is none and looks like none, such as a text for a person.
const readEntry = async (packageFolderPath: string, entry: Dirent): Promise<FoundEntry | null> =>
{
  // An author chose the name, so no character of it may steer the terminal that shows the fault.
  const pathText = formatAsciiJsonString(`${PROGRAMS_FOLDER_NAME}/${entry.name}`);

  if (entry.isSymbolicLink())
  {
    return buildFault(`${pathText} is a link, and no build and no proof follows one`);
  }

  if (entry.isDirectory())
  {
    return readProgramFolder(packageFolderPath, entry.name);
  }

  return findSourceLanguage(entry.name) === 'rattle'
    ? buildFault(`${pathText} belongs to no program, since each one is a folder, such as bins/serve with src/main.rt`)
    : null;
};

// What stands directly below bins/, without a name that starts with a dot: none where bins/ is no folder, and `linked`
// where it is a link, which is not followed. An error of the file system is thrown as it is.
export const loadProgramEntries = async (packageFolderPath: string): Promise<Dirent[] | 'linked'> =>
{
  const programsEntry = (await listEntries(packageFolderPath)).find((entry) => entry.name === PROGRAMS_FOLDER_NAME);

  if (programsEntry?.isSymbolicLink() === true)
  {
    return 'linked';
  }

  if (programsEntry?.isDirectory() !== true)
  {
    return [];
  }

  const entries = await listEntries(join(packageFolderPath, PROGRAMS_FOLDER_NAME));

  return entries.filter((entry) => !entry.name.startsWith('.'));
};

// Reads the names of the files alone. An error of the file system is thrown as it is.
export const loadPackagePrograms = async (packageFolderPath: string): Promise<PackagePrograms> =>
{
  const entries = await loadProgramEntries(packageFolderPath);

  if (entries === 'linked')
  {
    return { found: [], faults: [`${PROGRAMS_FOLDER_NAME} is a link, and no build and no proof follows one`] };
  }

  const found: ProofProgram[] = [];
  const faults: string[] = [];

  for (const entry of entries.toSorted((left, right) => compareCodeUnits(left.name, right.name)))
  {
    const read = await readEntry(packageFolderPath, entry);

    if (read?.kind === 'program')
    {
      found.push(read.program);
    }

    if (read?.kind === 'fault')
    {
      faults.push(read.fault);
    }
  }

  return { found: found, faults: faults };
};
