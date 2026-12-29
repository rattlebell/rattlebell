// The folders of a package, and of each program below its bins/, that hold its sources: one for the code, the others for
// the logic. Packing and the compiler take the same paths.
export const CODE_FOLDER_NAME = 'src';
export const PROOFS_FOLDER_NAME = 'proofs';
export const logicFolderNames = ['specs', 'lemmas', PROOFS_FOLDER_NAME];

export const sourceFolderNames = [CODE_FOLDER_NAME, ...logicFolderNames];

// The programs of a package beside its root crate: each folder below bins/ is one, of the name of that folder.
export const PROGRAMS_FOLDER_NAME = 'bins';
