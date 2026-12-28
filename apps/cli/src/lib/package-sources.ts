import { join } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';

import { MANIFEST_ROOT_DEFAULT } from '@rattlebell/contract/manifest';
import { crateRootFilePaths } from '@rattlebell/proof-system/proof-project';
import { CODE_FOLDER_NAME } from '@rattlebell/proof-system/source-folders';

import { loadFolderPrograms } from './crate-manifests.ts';
import { listFolderEntries } from './file-system.ts';

// The root file the manifest of a folder with sources names: the one that stands there, else the default. Null for a
// folder without sources, which has no code and nothing below bins/ that is a program or looks like one.
export const loadSourceRootPath = async (folderPath: string): Promise<BellResult<string | null>> =>
{
  const codeEntries = await listFolderEntries(join(folderPath, CODE_FOLDER_NAME));

  if (!codeEntries.success)
  {
    return codeEntries;
  }

  const programs = await loadFolderPrograms(folderPath);

  if (!programs.success)
  {
    return programs;
  }

  const codePaths = codeEntries.value
    .filter((entry) => !entry.name.startsWith('.'))
    .map((entry) => `${CODE_FOLDER_NAME}/${entry.name}`);

  if (codePaths.length === 0 && programs.value.found.length === 0 && programs.value.faults.length === 0)
  {
    return { success: true, value: null };
  }

  const rootFilePath = crateRootFilePaths.find((path) => codePaths.includes(path));

  return { success: true, value: rootFilePath ?? MANIFEST_ROOT_DEFAULT };
};
