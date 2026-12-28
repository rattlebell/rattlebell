import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { getSpecValue } from '../testing/bell-result.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { loadSourceRootPath } from './package-sources.ts';

type SourcesCase = {
  title: string;
  paths: string[];
  rootFilePath: string | null;
};

const sourcesCases: SourcesCase[] = [
  { title: 'null for an empty folder', paths: [], rootFilePath: null },
  { title: 'null for files that are no sources', paths: ['README.md', 'bins/README.md'], rootFilePath: null },
  { title: 'null for a src that holds a dot file alone', paths: ['src/.gitkeep'], rootFilePath: null },
  { title: 'src/lib.rt', paths: ['src/lib.rt'], rootFilePath: 'src/lib.rt' },
  { title: 'src/lib.rs', paths: ['src/lib.rs'], rootFilePath: 'src/lib.rs' },
  { title: 'src/main.rt', paths: ['src/main.rt', 'src/helper.rt'], rootFilePath: 'src/main.rt' },
  { title: 'the library where both roots stand', paths: ['src/main.rt', 'src/lib.rt'], rootFilePath: 'src/lib.rt' },
  { title: 'the default for code without a root file', paths: ['src/helper.rt'], rootFilePath: 'src/lib.rt' },
  { title: 'the default for a program below bins', paths: ['bins/serve/src/main.rt'], rootFilePath: 'src/lib.rt' },
  { title: 'the default for a fault below bins', paths: ['bins/serve.rt'], rootFilePath: 'src/lib.rt' },
];

describe('loadSourceRootPath', () =>
{
  it.each(sourcesCases)('answers $title', async (sourcesCase) =>
  {
    const folderPath = await createTemporaryFolder();

    for (const path of sourcesCase.paths)
    {
      await mkdir(dirname(join(folderPath, path)), { recursive: true });
      await writeFile(join(folderPath, path), '');
    }

    expect(getSpecValue(await loadSourceRootPath(folderPath))).toBe(sourcesCase.rootFilePath);
  });
});
