import { join } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageEntries } from '@rattlebell/proof-system/proof-system';

import { MANIFEST_FILE_NAME, MANIFEST_ROOT_DEFAULT } from '@rattlebell/contract/manifest';
import { getCrateKind } from '@rattlebell/proof-system/proof-project';
import { CODE_FOLDER_NAME, crateRootFilePaths } from '@rattlebell/proof-system/source-folders';

import type { ReportCommandEvent } from '../command.ts';
import type { Project } from './project.ts';

import { listFolderEntries, loadEntryStats } from './file-system.ts';
import { loadFolderInternalCrates, loadFolderPrograms } from './installed-packages.ts';

// The archive can carry all four files, but the tools of Rattle take only the one named by the manifest.
export const reportOtherRoots = (root: string, paths: string[], report: ReportCommandEvent): void =>
{
  if (!crateRootFilePaths.includes(root))
  {
    return;
  }

  const others = crateRootFilePaths.filter((path) => path !== root && paths.includes(path));

  if (others.length > 0)
  {
    const programHint = others.some((path) => getCrateKind(path) === 'program')
      ? ' For a separate program, use a path such as bins/serve/src/main.rt.'
      : '';

    report({
      kind: 'notice',
      text: `The root in ${MANIFEST_FILE_NAME} is ${root}. Builds and proofs skip ${
        others.join(', ')
      }. To use a different root, change the root field.${programHint}`,
    });
  }
};

// Leave errors of the source tree to the command that reads it. Never follow a linked src folder for a notice.
export const reportProjectRoots = async (project: Project, report: ReportCommandEvent): Promise<void> =>
{
  const folder = join(project.folderPath, CODE_FOLDER_NAME);
  const stats = await loadEntryStats(folder);

  if (!stats.success || !stats.value?.isDirectory())
  {
    return;
  }

  const entries = await listFolderEntries(folder);

  if (entries.success)
  {
    const paths = entries.value.filter((entry) => entry.isFile()).map((entry) => `${CODE_FOLDER_NAME}/${entry.name}`);

    reportOtherRoots(project.manifest.root, paths, report);
  }
};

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

  // The root is not known yet, and whether there is any entry or fault does not depend on it.
  const programs = await loadFolderPrograms({
    folderPath: folderPath,
    packageName: packageName,
    rootFilePath: MANIFEST_ROOT_DEFAULT,
  });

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
