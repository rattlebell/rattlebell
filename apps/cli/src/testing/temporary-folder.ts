import { createTemporaryFolder as createFolderOfTest } from '@rattlebell/child-process/temporary-folder.fixtures';

import { deleteFolderTree } from '../lib/file-system.ts';

// The temporary folder of a test, whose removal takes the read-only folders of the store too.
export const createTemporaryFolder = async (): Promise<string> =>
{
  return createFolderOfTest(deleteFolderTree);
};
