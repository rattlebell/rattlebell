import { mkdir, rmdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTemporaryFolder } from './temporary-folder.fixtures.ts';

// Vitest calls the hooks of onTestFinished in reverse order, so one registered before the folder exists runs after the
// folder went.
describe('createTemporaryFolder', () =>
{
  it('gives a folder that is gone with all it holds once the test finished', async () =>
  {
    let folderPath = '';

    onTestFinished(async () =>
    {
      await expect(stat(folderPath)).rejects.toThrow(`ENOENT: no such file or directory, stat '${folderPath}'`);
    });

    folderPath = await createTemporaryFolder();
    await mkdir(join(folderPath, 'src'));
    await writeFile(join(folderPath, 'src', 'lib.rt'), 'fn main() {}');
  });

  it('leaves the removal to the function it is given', async () =>
  {
    const removeFolder = vi.fn<(folderPath: string) => Promise<void>>(() => Promise.resolve());
    let folderPath = '';

    onTestFinished(async () =>
    {
      expect(removeFolder).toHaveBeenCalledExactlyOnceWith(folderPath);
      // Rejects where the folder is gone already.
      await rmdir(folderPath);
    });

    folderPath = await createTemporaryFolder(removeFolder);
  });
});
