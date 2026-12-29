import { join } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageEntries } from '@rattlebell/proof-system/proof-system';

import { MANIFEST_ROOT_DEFAULT } from '@rattlebell/contract/manifest';
import { CODE_FOLDER_NAME, crateRootFilePaths } from '@rattlebell/proof-system/source-folders';

import { listFolderEntries } from './file-system.ts';
import { loadFolderInternalCrates, loadFolderPrograms } from './installed-crates.ts';

const hasEntries = (entries: PackageEntries<unknown>): boolean =>
{
  return entries.found.length > 0 || entries.faults.length > 0;
};

// The root file the manifest of a folder with sources names: the one that stands there, else the default. Null for a
// folder without sources, which has no code and nothing below bins/ or crates/ that is a crate or looks like one.
export const loadSourceRootPath = async (
  folderPath: string,
  // The one the package in the folder gets.
  packageName: PackageName,
): Promise<BellResult<string | null>> =>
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

  const internalCrates = await loadFolderInternalCrates(folderPath, packageName);

  if (!internalCrates.success)
  {
    return internalCrates;
  }

  const codePaths = codeEntries.value
    .filter((entry) => !entry.name.startsWith('.'))
    .map((entry) => `${CODE_FOLDER_NAME}/${entry.name}`);

  if (codePaths.length === 0 && !hasEntries(programs.value) && !hasEntries(internalCrates.value))
  {
    return { success: true, value: null };
  }

  const rootFilePath = crateRootFilePaths.find((path) => codePaths.includes(path));

  return { success: true, value: rootFilePath ?? MANIFEST_ROOT_DEFAULT };
};
