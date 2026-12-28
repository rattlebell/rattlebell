import type { Dirent } from 'node:fs';

import type { PackagePrograms, ProofProgram } from './proof-system.ts';

import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { formatAsciiJsonString } from '@rattlebell/archive/rules';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { PACKAGE_LOCAL_NAME_MAX_LENGTH } from '@rattlebell/contract/limits';
import { programNameSchema } from '@rattlebell/contract/names';
import { rootFilePathsByKind } from '@rattlebell/contract/rattle-manifest';

// The programs of a package beside its root crate: each folder below bins/ is one, of the name of that folder.
export const PROGRAMS_FOLDER_NAME = 'bins';

export const noPackagePrograms: PackagePrograms = { found: [], faults: [] };

const CODE_FOLDER_NAME = 'src';
const codeFileExtensions = ['.rt', '.rs'];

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

const findRootFilePaths = async (programFolderPath: string): Promise<string[]> =>
{
  const programEntries = await listEntries(programFolderPath);

  if (!programEntries.some((entry) => entry.name === CODE_FOLDER_NAME && entry.isDirectory()))
  {
    return [];
  }

  const codeEntries = await listEntries(join(programFolderPath, CODE_FOLDER_NAME));

  return rootFilePathsByKind.program.filter((path) =>
  {
    return codeEntries.some((entry) => `${CODE_FOLDER_NAME}/${entry.name}` === path && entry.isFile());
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

  const [rootFilePath, otherRootFilePath] = await findRootFilePaths(join(packageFolderPath, folderPath));

  if (rootFilePath === undefined)
  {
    return buildFault(
      `the folder ${folderText} holds no regular file at src/main.rt or src/main.rs, so it is no program`,
    );
  }

  if (otherRootFilePath !== undefined)
  {
    return buildFault(`the folder ${folderText} holds src/main.rt and src/main.rs, and a program has one root file`);
  }

  return {
    kind: 'program',
    program: { name: name.data, folderPath: folderPath, rootFilePath: rootFilePath },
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

  return codeFileExtensions.some((extension) => entry.name.endsWith(extension))
    ? buildFault(`${pathText} belongs to no program, since each one is a folder, such as bins/serve with src/main.rt`)
    : null;
};

// Reads the names of the files alone, and none whose name starts with a dot. An error of the file system is thrown as
// it is.
export const loadPackagePrograms = async (packageFolderPath: string): Promise<PackagePrograms> =>
{
  const programsEntry = (await listEntries(packageFolderPath)).find((entry) => entry.name === PROGRAMS_FOLDER_NAME);

  if (programsEntry?.isSymbolicLink() === true)
  {
    return { found: [], faults: [`${PROGRAMS_FOLDER_NAME} is a link, and no build and no proof follows one`] };
  }

  if (programsEntry?.isDirectory() !== true)
  {
    return noPackagePrograms;
  }

  const entries = (await listEntries(join(packageFolderPath, PROGRAMS_FOLDER_NAME)))
    .filter((entry) => !entry.name.startsWith('.'))
    .toSorted((left, right) => compareCodeUnits(left.name, right.name));
  const found: ProofProgram[] = [];
  const faults: string[] = [];

  for (const entry of entries)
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
