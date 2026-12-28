import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';

const repositoryRootPath = join(import.meta.dirname, '../../..');

// npm and vsce pack only files below the package root, so the licence texts of the repository are copied there.
export const copyLicenceTexts = async (folderPath: string): Promise<void> =>
{
  for (const fileName of ['LICENSE', 'NOTICE'])
  {
    await copyFile(join(repositoryRootPath, fileName), join(folderPath, fileName));
  }
};
