import type { BellResult } from '@rattlebell/contract/errors';
import type { SourceFile } from '@rattlebell/proof-system/package/sources';

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { collectEachResult } from '@rattlebell/contract/errors';
import { copyPackageFiles, findPackageFilePaths, loadPackageSources } from '@rattlebell/proof-system/package/sources';

import { attemptFileSystemCall } from './file-system.ts';

// The sources of the package in the folder, in the order of their paths.
export const loadSourceFiles = async (packageFolderPath: string): Promise<BellResult<SourceFile[]>> =>
{
  const sources = await attemptFileSystemCall({
    action: 'list the sources of',
    path: packageFolderPath,
    call: () => loadPackageSources(packageFolderPath),
  });

  if (!sources.success)
  {
    return sources;
  }

  return collectEachResult(sources.value, async (source): Promise<BellResult<SourceFile>> =>
  {
    const filePath = join(packageFolderPath, source.path);
    const content = await attemptFileSystemCall({ action: 'read', path: filePath, call: () => readFile(filePath) });

    return content.success ? { success: true, value: { ...source, content: content.value } } : content;
  });
};

// Copies the files of any kind in the source folders of a package, of its internal crates, and of its programs, without
// its manifest. It makes each folder a file needs, so a package without a file leaves the other folder as it was.
export const copySourceFiles = async (params: {
  fromFolderPath: string;
  toFolderPath: string;
}): Promise<BellResult<null>> =>
{
  return attemptFileSystemCall({
    action: 'copy the sources of',
    path: params.fromFolderPath,
    call: async () =>
    {
      await copyPackageFiles({
        fromFolderPath: params.fromFolderPath,
        toFolderPath: params.toFolderPath,
        filePaths: await findPackageFilePaths(params.fromFolderPath),
      });

      return null;
    },
  });
};
