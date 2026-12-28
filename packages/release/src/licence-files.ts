import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';

const repositoryPath = join(import.meta.dirname, '..', '..', '..');

export const copyLicenceFiles = async (folderPath: string): Promise<void> =>
{
  for (const fileName of ['LICENSE', 'NOTICE'])
  {
    await copyFile(join(repositoryPath, fileName), join(folderPath, fileName));
  }
};
