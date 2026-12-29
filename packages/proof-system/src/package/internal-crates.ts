import type { InternalCrateFolderName, InternalCrateName, PackageName } from '@rattlebell/contract/names';

import type { CrateFolder, PackageEntries } from '../proof-system.ts';
import type { ReadCrateFolder } from './crate-folders.ts';
import type { PackageEntry } from './entries.ts';
import type { PackageRules } from './rules.ts';

import { formatAsciiJsonString } from '@rattlebell/archive/rules';
import {
  buildInternalCrateName,
  internalCrateFolderNameSchema,
  internalCrateNameSchema,
} from '@rattlebell/contract/names';

import { refuseSurplusEntries } from '../proof-project.ts';
import {
  CODE_FOLDER_NAME,
  INTERNAL_CRATES_FOLDER_NAME,
  packageCratesFolderNames,
  PROGRAMS_FOLDER_NAME,
} from '../source-folders.ts';
import { findRootFileNames, loadCrateFolders } from './crate-folders.ts';
import { buildEntryFault } from './entries.ts';

const judgeInternalCrate = (params: {
  packageName: PackageName;
  crateNameMaxLength: number;
  folder: ReadCrateFolder<InternalCrateFolderName>;
}): PackageEntry<InternalCrateName> =>
{
  const folderText = formatAsciiJsonString(params.folder.path);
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
      `the folder ${folderText} holds ${CODE_FOLDER_NAME}/${programFileName}, and an internal crate is a library, so a program belongs in a folder below ${PROGRAMS_FOLDER_NAME}/`,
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

  if (params.rules.internalCrateMaxCount === null || crateCount <= params.rules.internalCrateMaxCount)
  {
    return folders;
  }

  return refuseSurplusEntries({
    entries: folders,
    countText: `${crateCount} internal crates`,
    maxCount: params.rules.internalCrateMaxCount,
  });
};
