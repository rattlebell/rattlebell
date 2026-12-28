import type { BellResult } from '@rattlebell/contract/errors';
import type { SourceFile } from '@rattlebell/proof-system/package-sources';

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { collectEachResult } from '@rattlebell/contract/errors';
import { loadPackageSources } from '@rattlebell/proof-system/package-sources';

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
