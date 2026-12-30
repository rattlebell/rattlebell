import type { PackageName, ProgramName } from '@rattlebell/contract/names';

import type { CrateFolder, PackageEntries, PackagePrograms } from '../proof-system.ts';
import type { PackageRules } from './rules.ts';

import { PACKAGE_PROGRAM_MAX_COUNT } from '@rattlebell/contract/limits';
import { programNameSchema } from '@rattlebell/contract/names';

import { findRootProgramName, refuseSurplusEntries } from '../proof-project.ts';
import { PROGRAMS_FOLDER_NAME } from '../source-folders.ts';
import { loadCrateFolders } from './crate-folders.ts';

export const noPackagePrograms: PackagePrograms = { found: [], faults: [] };

// The programs of a package, with a fault for more than it may have, the one of its root file counted, and for one that
// bears the name of that root program.
const checkPrograms = (params: {
  packageName: PackageName;
  rootFilePath: string;
  programs: PackageEntries<CrateFolder<ProgramName>>;
}): PackageEntries<CrateFolder<ProgramName>> =>
{
  const rootProgramName = findRootProgramName(params.packageName, params.rootFilePath);
  const programCount = params.programs.found.length + (rootProgramName === null ? 0 : 1);

  if (programCount > PACKAGE_PROGRAM_MAX_COUNT)
  {
    return refuseSurplusEntries({
      entries: params.programs,
      countText: `${programCount} programs`,
      maxCount: PACKAGE_PROGRAM_MAX_COUNT,
    });
  }

  const namesake = params.programs.found.find((program) => program.name === rootProgramName);

  if (namesake === undefined)
  {
    return params.programs;
  }

  return {
    ...params.programs,
    faults: [
      ...params.programs.faults,
      `${params.rootFilePath} and ${namesake.folderPath} are both the program ${rootProgramName}, and each needs a name of its own`,
    ],
  };
};

// The programs below bins/, as the names of their files say them, with every fault a build of the package ends with. An
// error of the file system is thrown as it is.
export const loadProgramFolders = async (params: {
  packageName: PackageName;
  rootFilePath: string;
  packageFolderPath: string;
  rules: PackageRules;
}): Promise<PackageEntries<CrateFolder<ProgramName>>> =>
{
  const programs = await loadCrateFolders({
    packageFolderPath: params.packageFolderPath,
    folderName: PROGRAMS_FOLDER_NAME,
    kind: 'program',
    noun: 'program',
    exampleText: 'bins/serve with src/main.rt',
    // Not AnTT, since a package that is out may hold such a file here, which no bell refused.
    looseLanguages: ['rattle'],
    nestedPackages: params.rules.nestedPackages,
    folderNameSchema: programNameSchema,
    judgeFolder: (folder) => ({ kind: 'found', entry: folder.name }),
  });

  return checkPrograms({ packageName: params.packageName, rootFilePath: params.rootFilePath, programs: programs });
};
