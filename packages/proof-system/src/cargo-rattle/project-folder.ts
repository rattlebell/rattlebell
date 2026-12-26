import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { ProofCrate } from '../proof-system.ts';
import type { ToolProject } from './tool-project.ts';

import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { PROOF_RECORD_PATH } from './proof-record.ts';
import { isCrateSourcePath, sourceFolderNames } from './tool-project.ts';

// The folders below the work folder of a run. The tool writes to no other place.
export type ToolFolders = {
  workFolderPath: string;
  projectFolderPath: string;
  targetFolderPath: string;
  // Where the tool keeps its cache and its seal of the proof kit, which make a later run faster.
  homeFolderPath: string;
  temporaryFolderPath: string;
};

export const getToolFolders = (workFolderPath: string): ToolFolders =>
{
  return {
    workFolderPath: workFolderPath,
    projectFolderPath: join(workFolderPath, 'project'),
    targetFolderPath: join(workFolderPath, 'target'),
    homeFolderPath: join(workFolderPath, 'home'),
    temporaryFolderPath: join(workFolderPath, 'temporary'),
  };
};

const isSystemError = (error: unknown): error is NodeJS.ErrnoException =>
{
  return error instanceof Error && 'code' in error;
};

const attemptFolderCall = async <T>(folderPath: string, call: () => Promise<T>): Promise<BellResult<T>> =>
{
  try
  {
    return { success: true, value: await call() };
  }
  catch (e)
  {
    if (!isSystemError(e))
    {
      throw e;
    }

    return {
      success: false,
      error: {
        code: 'file-system-failed',
        message: `rattlebell could not prepare the project in ${folderPath}: ${e.message}.`,
        fix:
          `Fix the cause the file system names, such as missing permissions or a full disk at ${folderPath}, then run the same command again.`,
      },
    };
  }
};

// Copies the sources of the crate below one folder of its package, and answers their paths within the package. An entry
// is read as it stands, so a link is neither a file nor a folder here and never followed. A pack leaves out each entry
// whose name starts with a dot, so none is a source, and no copy walks into the folder .rattlebell of a project below.
const copySourceFolder = async (params: {
  crate: ProofCrate;
  crateFolderPath: string;
  relativeFolderPath: string;
}): Promise<string[]> =>
{
  const entries = await readdir(join(params.crate.folderPath, params.relativeFolderPath), { withFileTypes: true });
  const copiedPaths: string[] = [];

  for (const entry of entries)
  {
    if (entry.name.startsWith('.'))
    {
      continue;
    }

    const relativePath = `${params.relativeFolderPath}/${entry.name}`;

    if (entry.isDirectory())
    {
      copiedPaths.push(...await copySourceFolder({ ...params, relativeFolderPath: relativePath }));
    }

    if (entry.isFile() && isCrateSourcePath(params.crate, relativePath))
    {
      const targetPath = join(params.crateFolderPath, relativePath);

      await mkdir(dirname(targetPath), { recursive: true });
      await copyFile(join(params.crate.folderPath, relativePath), targetPath);
      copiedPaths.push(relativePath);
    }
  }

  return copiedPaths;
};

// Answers the paths of the copied files within the package. An error of the file system is thrown as it is.
export const copyCrateSources = async (crate: ProofCrate, crateFolderPath: string): Promise<string[]> =>
{
  const entries = await readdir(crate.folderPath, { withFileTypes: true });
  const folderNames = entries
    .filter((entry) => entry.isDirectory() && sourceFolderNames.includes(entry.name))
    .map((entry) => entry.name);
  const copiedPaths: string[] = [];

  await mkdir(crateFolderPath, { recursive: true });

  for (const folderName of folderNames)
  {
    const copiedFolderPaths = await copySourceFolder({
      crate: crate,
      crateFolderPath: crateFolderPath,
      relativeFolderPath: folderName,
    });

    copiedPaths.push(...copiedFolderPaths);
  }

  return copiedPaths;
};

export type WrittenProject = {
  // The crates whose package holds no regular file at the path of its root.
  rootlessCrateNames: PackageName[];
};

// Writes the project in place of the one an earlier run left, and removes the record of its proof, so nothing of that
// run can answer for this one.
export const writeToolProject = async (
  toolProject: ToolProject,
  folders: ToolFolders,
): Promise<BellResult<WrittenProject>> =>
{
  return attemptFolderCall(folders.workFolderPath, async () =>
  {
    await rm(folders.projectFolderPath, { recursive: true, force: true });
    await rm(join(folders.targetFolderPath, PROOF_RECORD_PATH), { force: true });

    for (const folderPath of [folders.projectFolderPath, folders.homeFolderPath, folders.temporaryFolderPath])
    {
      await mkdir(folderPath, { recursive: true });
    }

    for (const file of toolProject.generatedFiles)
    {
      const filePath = join(folders.projectFolderPath, file.relativePath);

      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(filePath, file.text);
    }

    const rootlessCrateNames: PackageName[] = [];

    for (const crate of toolProject.crates)
    {
      const copiedPaths = await copyCrateSources(crate, join(folders.projectFolderPath, crate.name));

      if (!copiedPaths.includes(crate.rootFilePath))
      {
        rootlessCrateNames.push(crate.name);
      }
    }

    return { rootlessCrateNames: rootlessCrateNames };
  });
};

// null where the run wrote none.
export const loadProofRecordText = async (folders: ToolFolders): Promise<BellResult<string | null>> =>
{
  return attemptFolderCall(folders.workFolderPath, async () =>
  {
    try
    {
      return await readFile(join(folders.targetFolderPath, PROOF_RECORD_PATH), 'utf8');
    }
    catch (e)
    {
      if (isSystemError(e) && e.code === 'ENOENT')
      {
        return null;
      }

      throw e;
    }
  });
};
