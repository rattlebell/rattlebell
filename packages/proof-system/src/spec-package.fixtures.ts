import { writeEmptyFolderFiles } from '@rattlebell/archive/archive.fixtures';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';

export const createSpecPackage = async (relativePaths: string[]): Promise<string> =>
{
  const folderPath = await createTemporaryFolder();

  await writeEmptyFolderFiles(folderPath, relativePaths);

  return folderPath;
};
