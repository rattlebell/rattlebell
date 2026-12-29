import type { ProofCrate } from './proof-system.ts';

import { getFileName } from '@rattlebell/contract/file-name';
import { findSourceLanguage } from '@rattlebell/contract/source-language';

// The folders of a package, and of each crate below its bins/ and crates/, that hold its sources: one for the code, the
// others for the logic.
export const CODE_FOLDER_NAME = 'src';
export const PROOFS_FOLDER_NAME = 'proofs';
const logicFolderNames = ['specs', 'lemmas', PROOFS_FOLDER_NAME];

export const sourceFolderNames = [CODE_FOLDER_NAME, ...logicFolderNames];

// The programs of a package beside its root crate: each folder below bins/ is one, of the name of that folder.
export const PROGRAMS_FOLDER_NAME = 'bins';

// The internal crates of a package: each folder below crates/ is one, named after the package and that folder.
export const INTERNAL_CRATES_FOLDER_NAME = 'crates';

// The folders that hold crates of a package, and of no crate in it.
export const packageCratesFolderNames = [PROGRAMS_FOLDER_NAME, INTERNAL_CRATES_FOLDER_NAME];

// The name a new project takes stands first.
export const crateRootFileNames: Record<ProofCrate['kind'], [string, ...string[]]> = {
  library: ['lib.rt', 'lib.rs'],
  program: ['main.rt', 'main.rs'],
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
