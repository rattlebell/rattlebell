import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { ProofCrate } from '../proof-system.ts';
import type { SourcePathPredicate, ToolProject } from './tool-project.ts';

import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';

import { attemptSystemCall } from '@rattlebell/contract/system-call';

import { PROOF_RECORD_PATH } from './proof-record.ts';
import { sourceFolderNames } from './tool-project.ts';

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

// The paths of the sources of the crate within its package, with forward slashes. An entry is read as it stands, so a
// link is neither a file nor a folder here and never followed.
const findCrateSourcePaths = async (crate: ProofCrate, isSourcePath: SourcePathPredicate): Promise<string[]> =>
{
  const packageEntries = await readdir(crate.folderPath, { withFileTypes: true });
  const sourcePaths: string[] = [];

  for (const packageEntry of packageEntries)
  {
    if (!packageEntry.isDirectory() || !sourceFolderNames.includes(packageEntry.name))
    {
      continue;
    }

    const sourceFolderPath = join(crate.folderPath, packageEntry.name);

    for (const entry of await readdir(sourceFolderPath, { recursive: true, withFileTypes: true }))
    {
      const relativePath = relative(crate.folderPath, join(entry.parentPath, entry.name)).replaceAll(sep, '/');

      if (entry.isFile() && isSourcePath(crate, relativePath))
      {
        sourcePaths.push(relativePath);
      }
    }
  }

  return sourcePaths;
};

// Answers the paths of the copied files within the package.
const copyCrateSources = async (params: {
  crate: ProofCrate;
  crateFolderPath: string;
  isSourcePath: SourcePathPredicate;
}): Promise<string[]> =>
{
  const sourcePaths = await findCrateSourcePaths(params.crate, params.isSourcePath);

  await mkdir(params.crateFolderPath, { recursive: true });

  for (const sourcePath of sourcePaths)
  {
    const targetPath = join(params.crateFolderPath, sourcePath);

    await mkdir(dirname(targetPath), { recursive: true });
    await copyFile(join(params.crate.folderPath, sourcePath), targetPath);
  }

  return sourcePaths;
};

export type WrittenProject = {
  // The crates whose package holds no regular file at the path of its root.
  rootlessCrateNames: PackageName[];
};

// Writes the project in place of the one an earlier run left, and removes the record of its proof, so nothing of that
// run can answer for this one.
export const writeToolProject = async (params: {
  toolProject: ToolProject;
  folders: ToolFolders;
  // The files of each package it copies.
  isSourcePath: SourcePathPredicate;
}): Promise<BellResult<WrittenProject>> =>
{
  const projectFolderPath = params.folders.projectFolderPath;
  const written = await attemptSystemCall(async () =>
  {
    await rm(projectFolderPath, { recursive: true, force: true });
    await rm(join(params.folders.targetFolderPath, PROOF_RECORD_PATH), { force: true });

    for (const folderPath of [projectFolderPath, params.folders.homeFolderPath, params.folders.temporaryFolderPath])
    {
      await mkdir(folderPath, { recursive: true });
    }

    for (const file of params.toolProject.generatedFiles)
    {
      const filePath = join(projectFolderPath, file.relativePath);

      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(filePath, file.text);
    }

    const rootlessCrateNames: PackageName[] = [];

    for (const crate of params.toolProject.crates)
    {
      const copiedPaths = await copyCrateSources({
        crate: crate,
        crateFolderPath: join(projectFolderPath, crate.name),
        isSourcePath: params.isSourcePath,
      });

      if (!copiedPaths.includes(crate.rootFilePath))
      {
        rootlessCrateNames.push(crate.name);
      }
    }

    return { rootlessCrateNames: rootlessCrateNames };
  });

  if (written.success)
  {
    return written;
  }

  const systemCode = written.error.code;
  const workFolderPath = params.folders.workFolderPath;

  return {
    success: false,
    error: {
      code: 'file-system-failed',
      message: `rattlebell could not prepare the project in ${workFolderPath}: the file system answered ${systemCode}.`,
      fix:
        `Find why the file system answered ${systemCode}, such as missing permissions or a full disk at ${workFolderPath}, or a source file of a package that cannot be read. Fix that cause, then run the same command again.`,
    },
  };
};

export const buildReadError = (params: {
  // What the path holds, such as `the proof kit`.
  subject: string;
  path: string;
  systemCode: string;
}): BellError =>
{
  return {
    code: 'file-system-failed',
    message:
      `rattlebell could not read ${params.subject} ${params.path}: the file system answered ${params.systemCode}.`,
    fix:
      `Find why the file system answered ${params.systemCode} for ${params.path}, such as missing permissions. Fix that cause, then run the same command again.`,
  };
};

// null where the run wrote none.
export const loadProofRecordText = async (folders: ToolFolders): Promise<BellResult<string | null>> =>
{
  const recordPath = join(folders.targetFolderPath, PROOF_RECORD_PATH);
  const recordText = await attemptSystemCall(() => readFile(recordPath, 'utf8'));

  if (recordText.success)
  {
    return recordText;
  }

  const systemCode = recordText.error.code;

  if (systemCode === 'ENOENT')
  {
    return { success: true, value: null };
  }

  return {
    success: false,
    error: buildReadError({ subject: 'the record of the proof', path: recordPath, systemCode: systemCode }),
  };
};
