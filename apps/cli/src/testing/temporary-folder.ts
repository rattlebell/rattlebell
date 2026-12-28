import { writeFolderFiles } from '@rattlebell/archive/archive.fixtures';
import { createTemporaryFolder as createFolderOfTest } from '@rattlebell/child-process/temporary-folder.fixtures';

import { deleteFolderTree } from '../lib/file-system.ts';

// The temporary folder of a test, whose removal takes the read-only folders of the store too.
export const createTemporaryFolder = async (): Promise<string> =>
{
  return createFolderOfTest(deleteFolderTree);
};

export const createTemporaryFolderOfFiles = async (files: Record<string, string | Uint8Array>): Promise<string> =>
{
  const folderPath = await createTemporaryFolder();

  await writeFolderFiles(folderPath, files);

  return folderPath;
};
