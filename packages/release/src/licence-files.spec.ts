import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import { copyLicenceFiles } from './licence-files.ts';

const repositoryRootPath = join(import.meta.dirname, '../../..');

describe('copyLicenceFiles', () =>
{
  it('copies the licence and the notice of the repository into the folder of a package', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await copyLicenceFiles(folderPath);

    for (const fileName of ['LICENSE', 'NOTICE'])
    {
      expect(await readFile(join(folderPath, fileName), 'utf8'))
        .toBe(await readFile(join(repositoryRootPath, fileName), 'utf8'));
    }
  });
});
