import type { ProofCrate } from './proof-system.ts';

import { getFileName } from '@rattlebell/contract/file-name';
import { CODE_FOLDER_NAME, logicFolderNames, programRootFileNames } from '@rattlebell/contract/source-folders';
import { findSourceLanguage } from '@rattlebell/contract/source-language';

export {
  CODE_FOLDER_NAME,
  INTERNAL_CRATES_FOLDER_NAME,
  logicFolderNames,
  packageCratesFolderNames,
  PROGRAMS_FOLDER_NAME,
  PROOFS_FOLDER_NAME,
  sourceFolderNames,
} from '@rattlebell/contract/source-folders';

// The name a new project takes stands first.
export const crateRootFileNames: Record<ProofCrate['kind'], [string, ...string[]]> = {
  library: ['lib.rt', 'lib.rs'],
  program: programRootFileNames,
};

// Relative to the folder of the crate.
export const listCrateRootFilePaths = (kind: ProofCrate['kind']): string[] =>
{
  return crateRootFileNames[kind].map((fileName) => `${CODE_FOLDER_NAME}/${fileName}`);
};

// Every root file the tools of Rattle take, those of a library first.
export const crateRootFilePaths = [...listCrateRootFilePaths('library'), ...listCrateRootFilePaths('program')];

// Says whether a file, by its path relative to the folder of a crate, belongs to that crate.
export type SourcePathPredicate = (crate: Pick<ProofCrate, 'rootFilePath'>, relativePath: string) => boolean;

// Beside the code stands any file, since the code can include it, but no second root file, since the tool makes a crate
// of each one it finds. Of the other folders the tool takes each file unasked, so one whose name starts with a dot, such
// as a draft, stays out there, as a pack leaves it out.
export const isCrateSourcePath: SourcePathPredicate = (crate, relativePath) =>
{
  if (crateRootFilePaths.includes(relativePath))
  {
    return relativePath === crate.rootFilePath;
  }

  if (relativePath.startsWith(`${CODE_FOLDER_NAME}/`))
  {
    return true;
  }

  return findSourceLanguage(relativePath) === 'antt'
    && !getFileName(relativePath).startsWith('.')
    && logicFolderNames.some((folderName) => relativePath.startsWith(`${folderName}/`));
};
