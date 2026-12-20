import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { RATTLE_TREE_VERIFIED_BUILD_PATHS } from '../toolchain/rattle-tree.ts';

// The version the .bazelversion of a spec Rattle tree names.
export const SPEC_BAZEL_VERSION = '9.3.1';

// A Rattle tree in folderPath, created as needed, that holds every path a verified build reads.
export const createSpecRattleTree = async (folderPath: string): Promise<void> =>
{
  for (const treePath of RATTLE_TREE_VERIFIED_BUILD_PATHS)
  {
    const absolutePath = join(folderPath, treePath.path);

    if (treePath.kind === 'folder')
    {
      await mkdir(absolutePath, { recursive: true });

      continue;
    }

    await mkdir(dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, treePath.path === '.bazelversion' ? `${SPEC_BAZEL_VERSION}\n` : '');

    if (treePath.kind === 'executable-file')
    {
      await chmod(absolutePath, 0o755);
    }
  }
};
