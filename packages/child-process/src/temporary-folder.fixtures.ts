import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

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

// Writes the text of each file below the folder, by its path within it.
export const writeFilesBelow = async (folderPath: string, files: Record<string, string>): Promise<void> =>
{
  for (const [relativePath, text] of Object.entries(files))
  {
    const filePath = join(folderPath, relativePath);

    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, text);
  }
};

// For what reads the names of the files alone.
export const writeEmptyFilesBelow = (folderPath: string, relativePaths: string[]): Promise<void> =>
{
  return writeFilesBelow(folderPath, Object.fromEntries(relativePaths.map((relativePath) => [relativePath, ''])));
};
