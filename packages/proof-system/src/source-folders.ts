// The folders of a package, and of each program below its bins/, that hold its sources: one for the code, the others for
// the logic.
export const CODE_FOLDER_NAME = 'src';
export const logicFolderNames = ['specs', 'lemmas', 'proofs'];

export const sourceFolderNames = [CODE_FOLDER_NAME, ...logicFolderNames];
