import type { InternalCrateFolderName, InternalCrateName, PackageName } from '@rattlebell/contract/names';

import type { ReadCrateFolder } from './crate/folders.ts';
import type { PackageEntry } from './package/entries.ts';
import type { PackageRules } from './package/rules.ts';
import type { CrateFolder, PackageEntries } from './proof-system.ts';

import {
  buildInternalCrateName,
  internalCrateFolderNameSchema,
  internalCrateNameSchema,
} from '@rattlebell/contract/names';

import { findRootFileNames, loadCrateFolders } from './crate/folders.ts';
import { buildEntryFault, formatEntryPath } from './package/entries.ts';
import { CODE_FOLDER_NAME, INTERNAL_CRATES_FOLDER_NAME, PROGRAMS_FOLDER_NAME } from './source-folders.ts';

// The folders that hold crates of a package, and of no crate in it.
const packageCratesFolderNames = [PROGRAMS_FOLDER_NAME, INTERNAL_CRATES_FOLDER_NAME];

const judgeInternalCrate = (params: {
  packageName: PackageName;
  crateNameMaxLength: number;
  folder: ReadCrateFolder<InternalCrateFolderName>;
}): PackageEntry<InternalCrateName> =>
{
  const folderText = formatEntryPath(params.folder.path);
  const cratesFolder = params.folder.entries.find((entry) =>
  {
    return packageCratesFolderNames.includes(entry.name) && entry.isDirectory();
  });

  if (cratesFolder !== undefined)
  {
    return buildEntryFault(
      `the folder ${folderText} holds a folder ${cratesFolder.name}, and only a package has programs and internal crates`,
    );
  }

  const [programFileName] = findRootFileNames(params.folder.codeEntries, 'program');

  if (programFileName !== undefined)
  {
    return buildEntryFault(
      `the folder ${folderText} holds ${CODE_FOLDER_NAME}/${programFileName}, and an internal crate is a library, with ${CODE_FOLDER_NAME}/lib.rt`,
    );
  }

  const crateName = buildInternalCrateName({ packageName: params.packageName, folderName: params.folder.name });

  return crateName.length > params.crateNameMaxLength
    ? buildEntryFault(
      `the folder ${folderText} names the crate ${crateName}, which has ${crateName.length} characters, and at most ${params.crateNameMaxLength} are allowed`,
    )
    : { kind: 'found', entry: internalCrateNameSchema.parse(crateName) };
};

// The internal crates of a package, as the names of its files say them. An error of the file system is thrown as it is.
export const loadInternalCrateFolders = async (params: {
  packageName: PackageName;
  packageFolderPath: string;
  rules: PackageRules;
}): Promise<PackageEntries<CrateFolder<InternalCrateName>>> =>
{
  const folders = await loadCrateFolders({
    packageFolderPath: params.packageFolderPath,
    folderName: INTERNAL_CRATES_FOLDER_NAME,
    kind: 'library',
    noun: 'internal crate',
    exampleText: 'crates/codec with src/lib.rt',
    looseLanguages: ['rattle', 'antt'],
    nestedPackages: params.rules.nestedPackages,
    folderNameSchema: internalCrateFolderNameSchema,
    judgeFolder: (folder) =>
    {
      return judgeInternalCrate({
        packageName: params.packageName,
        crateNameMaxLength: params.rules.crateNameMaxLength,
        folder: folder,
      });
    },
  });
  const crateCount = folders.found.length;
  const crateMaxCount = params.rules.internalCrateMaxCount;

  if (crateMaxCount === null || crateCount <= crateMaxCount)
  {
    return folders;
  }

  return {
    found: [],
    faults: [
      ...folders.faults,
      `the package has ${crateCount} internal crates, and at most ${crateMaxCount} are allowed`,
    ],
  };
};
