// The folders of a package, and of each crate below its bins/ and crates/, that hold its sources: one for the code, the
// others for the logic. Packing and the compiler take the same paths.
export const CODE_FOLDER_NAME = 'src';
export const PROOFS_FOLDER_NAME = 'proofs';
export const logicFolderNames = ['specs', 'lemmas', PROOFS_FOLDER_NAME];

export const sourceFolderNames = [CODE_FOLDER_NAME, ...logicFolderNames];

// The programs of a package beside its root crate: each folder below bins/ is one, of the name of that folder.
export const PROGRAMS_FOLDER_NAME = 'bins';

// The name a new program takes stands first.
export const programRootFileNames: [string, ...string[]] = ['main.rt', 'main.rs'];

// The internal crates of a package: each folder below crates/ is one, named after the package and that folder.
export const INTERNAL_CRATES_FOLDER_NAME = 'crates';

// The folders that hold crates of a package, and of no crate in it.
export const packageCratesFolderNames = [PROGRAMS_FOLDER_NAME, INTERNAL_CRATES_FOLDER_NAME];
