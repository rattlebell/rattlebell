import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { ProofCrate } from '../proof-system.ts';
import type { SourcePathPredicate, ToolProject } from './tool-project.ts';

import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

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

// The paths of the files below the folder, each within the package, with forward slashes. An entry is read as it stands,
// so a link is neither a file nor a folder here and never followed. A folder whose name starts with a dot holds no
// source and is not even listed, because another command can write to it meanwhile, as to the .rattlebell of a project.
const findFilePaths = async (packageFolderPath: string, relativeFolderPath: string): Promise<string[]> =>
{
  const entries = await readdir(join(packageFolderPath, relativeFolderPath), { withFileTypes: true });
  const filePaths: string[] = [];

  for (const entry of entries)
  {
    const relativePath = `${relativeFolderPath}/${entry.name}`;

    if (entry.isFile())
    {
      filePaths.push(relativePath);
    }

    if (entry.isDirectory() && !entry.name.startsWith('.'))
    {
      filePaths.push(...await findFilePaths(packageFolderPath, relativePath));
    }
  }

  return filePaths;
};

const findCrateSourcePaths = async (crate: ProofCrate, isSourcePath: SourcePathPredicate): Promise<string[]> =>
{
  const packageEntries = await readdir(crate.folderPath, { withFileTypes: true });
  const filePaths: string[] = [];

  for (const packageEntry of packageEntries)
  {
    if (packageEntry.isDirectory() && sourceFolderNames.includes(packageEntry.name))
    {
      filePaths.push(...await findFilePaths(crate.folderPath, packageEntry.name));
    }
  }

  return filePaths.filter((filePath) => isSourcePath(crate, filePath));
};

// Answers the paths of the copied files within the package. An error of the file system is thrown as it is.
export const copyCrateSources = async (params: {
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
export const writeToolProject = async (
  toolProject: ToolProject,
  folders: ToolFolders,
): Promise<BellResult<WrittenProject>> =>
{
  const projectFolderPath = folders.projectFolderPath;
  const written = await attemptSystemCall(async () =>
  {
    await rm(projectFolderPath, { recursive: true, force: true });
    await rm(join(folders.targetFolderPath, PROOF_RECORD_PATH), { force: true });

    for (const folderPath of [projectFolderPath, folders.homeFolderPath, folders.temporaryFolderPath])
    {
      await mkdir(folderPath, { recursive: true });
    }

    for (const file of toolProject.generatedFiles)
    {
      const filePath = join(projectFolderPath, file.relativePath);

      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(filePath, file.text);
    }

    const rootlessCrateNames: PackageName[] = [];

    for (const crate of toolProject.crates)
    {
      const copiedPaths = await copyCrateSources({
        crate: crate,
        crateFolderPath: join(projectFolderPath, crate.name),
        isSourcePath: toolProject.isSourcePath,
      });

      if (!copiedPaths.includes(crate.rootFilePath))
      {
        rootlessCrateNames.push(crate.name);
      }
    }

    for (const { crate } of toolProject.programs)
    {
      await copyCrateSources({
        crate: crate,
        crateFolderPath: join(projectFolderPath, crate.name),
        isSourcePath: toolProject.isSourcePath,
      });
    }

    return { rootlessCrateNames: rootlessCrateNames };
  });

  if (written.success)
  {
    return written;
  }

  const systemCode = written.error.code;
  const workFolderPath = folders.workFolderPath;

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
