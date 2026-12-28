import { createTemporaryFolder, writeEmptyFilesBelow } from '@rattlebell/child-process/temporary-folder.fixtures';

export const createSpecPackage = async (relativePaths: string[]): Promise<string> =>
{
  const folderPath = await createTemporaryFolder();

  await writeEmptyFilesBelow(folderPath, relativePaths);

  return folderPath;
};
