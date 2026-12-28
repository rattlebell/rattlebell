import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { onTestFinished } from 'vitest';

const removeFolderByForce = async (folderPath: string): Promise<void> =>
{
  await rm(folderPath, { recursive: true, force: true });
};

// A fresh folder under the temporary folder of the system, removed once the current test finished.
export const createTemporaryFolder = async (
  removeFolder: (folderPath: string) => Promise<void> = removeFolderByForce,
): Promise<string> =>
{
  // Not mkdtempDisposable, which the lowest Node.js of the CLI lacks. A fixture that also runs without vitest, on a newer
  // Node.js, takes that function itself, so there is no core of both to share.
  const folderPath = await mkdtemp(join(tmpdir(), 'rattlebell-spec-'));

  onTestFinished(async () =>
  {
    await removeFolder(folderPath);
  });

  return folderPath;
};
