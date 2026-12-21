import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { onTestFinished } from 'vitest';

// A fresh folder under the temporary folder of the system, removed once the current test finished.
export const createTemporaryFolder = async (): Promise<string> =>
{
  const folderPath = await mkdtemp(join(tmpdir(), 'rattlebell-spec-'));

  onTestFinished(async () =>
  {
    await rm(folderPath, { recursive: true, force: true });
  });

  return folderPath;
};
