import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { onTestFinished } from 'vitest';

import { deleteFolderTree } from '../lib/file-system.ts';

// A fresh folder under the temporary folder of the system, removed once the current test finished, read-only folders
// of the store included.
export const createTemporaryFolder = async (): Promise<string> =>
{
  const folderPath = await mkdtemp(join(tmpdir(), 'rattlebell-spec-'));

  onTestFinished(async () =>
  {
    await deleteFolderTree(folderPath);
  });

  return folderPath;
};
