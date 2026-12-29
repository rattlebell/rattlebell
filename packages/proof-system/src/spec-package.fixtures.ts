import { writeEmptyFolderFiles } from '@rattlebell/archive/archive.fixtures';
import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';

export const createSpecPackage = async (relativePaths: string[]): Promise<string> =>
{
  const folderPath = await createTemporaryFolder();

  await writeEmptyFolderFiles(folderPath, relativePaths);

  return folderPath;
};

export const createSpecPackageWithTexts = async (textsByPath: Record<string, string>): Promise<string> =>
{
  const folderPath = await createTemporaryFolder();

  await writeFolderFiles(folderPath, textsByPath);

  return folderPath;
};
