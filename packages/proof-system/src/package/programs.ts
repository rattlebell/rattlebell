import type { ProgramName } from '@rattlebell/contract/names';

import type { CrateFolder, PackageEntries, PackagePrograms } from '../proof-system.ts';
import type { PackageRules } from './rules.ts';

import { programNameSchema } from '@rattlebell/contract/names';

import { PROGRAMS_FOLDER_NAME } from '../source-folders.ts';
import { loadCrateFolders } from './crate-folders.ts';

export const noPackagePrograms: PackagePrograms = { found: [], faults: [] };

// The programs below bins/, as the names of their files say them. An error of the file system is thrown as it is.
export const loadProgramFolders = async (
  packageFolderPath: string,
  rules: PackageRules,
): Promise<PackageEntries<CrateFolder<ProgramName>>> =>
{
  return loadCrateFolders({
    packageFolderPath: packageFolderPath,
    folderName: PROGRAMS_FOLDER_NAME,
    kind: 'program',
    noun: 'program',
    exampleText: 'bins/serve with src/main.rt',
    // Not AnTT, since a package that is out may hold such a file here, which no bell refused.
    looseLanguages: ['rattle'],
    nestedPackages: rules.nestedPackages,
    folderNameSchema: programNameSchema,
    judgeFolder: (folder) => ({ kind: 'found', entry: folder.name }),
  });
};
