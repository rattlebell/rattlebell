import type { BellResult } from '@rattlebell/contract/errors';
import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';

import { isDeepStrictEqual } from 'node:util';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';

import type { Project } from './project.ts';

import { loadLockfile, saveLockfile } from './lockfile.ts';
import { loadManifest, loadProject, saveManifest } from './project.ts';

export type ProjectFiles = {
  project: Project;
  // null when the project holds none.
  lockfile: Lockfile | null;
};

export type InstalledProjectFiles = ProjectFiles & {
  lockfile: Lockfile;
};

export type ProjectFilesPlan = {
  manifest: Manifest;
  lockfile: Lockfile;
};

const loadLockfileBeside = async (project: Project): Promise<BellResult<ProjectFiles>> =>
{
  const lockfile = await loadLockfile(project.folderPath);

  if (!lockfile.success)
  {
    return lockfile;
  }

  return { success: true, value: { project: project, lockfile: lockfile.value } };
};

// Of the nearest folder upward from startFolderPath that holds a manifest.
export const loadNearestProjectFiles = async (startFolderPath: string): Promise<BellResult<ProjectFiles>> =>
{
  const project = await loadProject(startFolderPath);

  return project.success ? loadLockfileBeside(project.value) : project;
};

// For a command that cannot run without a lockfile; rerunCommandLine is the command the fix runs after the install.
export const loadInstalledProjectFiles = async (
  startFolderPath: string,
  rerunCommandLine: string,
): Promise<BellResult<InstalledProjectFiles>> =>
{
  const files = await loadNearestProjectFiles(startFolderPath);

  if (!files.success)
  {
    return files;
  }

  const { project, lockfile } = files.value;

  if (lockfile === null)
  {
    return {
      success: false,
      error: {
        code: 'not-installed',
        message: `The project folder ${project.folderPath} holds no ${LOCKFILE_FILE_NAME}.`,
        fix: `Run \`bell install\` in ${project.folderPath}, then run \`${rerunCommandLine}\` again.`,
      },
    };
  }

  return { success: true, value: { project: project, lockfile: lockfile } };
};

// Of exactly this folder, so a manifest deleted meanwhile never gives way to the one of a folder above.
export const loadProjectFiles = async (folderPath: string): Promise<BellResult<ProjectFiles>> =>
{
  const manifest = await loadManifest(folderPath);

  return manifest.success
    ? loadLockfileBeside({ folderPath: folderPath, manifest: manifest.value })
    : manifest;
};

type ProjectFilesUpdate<TInputs, TPlan> = {
  // The inputs the plan was prepared for, as they stood right before the write.
  replaced: TInputs;
  plan: TPlan;
  lockfileChanged: boolean;
};

// For a command that waits for a registry or a download between its read and its write of these files. The inputs are
// read again right before the write, and an edit made meanwhile starts a preparation of its own, also after a failed
// one: neither a plan nor a refusal of files that no longer stand reaches the caller.
export const updateProjectFiles = async <
  TInputs extends ProjectFiles,
  TPlan extends ProjectFilesPlan,
>(params: {
  loadInputs: () => Promise<BellResult<TInputs>>;
  prepareUpdate: (inputs: TInputs) => Promise<BellResult<TPlan>>;
}): Promise<BellResult<ProjectFilesUpdate<TInputs, TPlan>>> =>
{
  let inputs = await params.loadInputs();

  for (;;)
  {
    if (!inputs.success)
    {
      return inputs;
    }

    const plan = await params.prepareUpdate(inputs.value);
    const currentInputs = await params.loadInputs();

    if (!currentInputs.success || !isDeepStrictEqual(currentInputs.value, inputs.value))
    {
      inputs = currentInputs;
      continue;
    }

    if (!plan.success)
    {
      return plan;
    }

    const { project, lockfile } = inputs.value;
    const lockfileChanged = !isDeepStrictEqual(plan.value.lockfile, lockfile);

    if (!isDeepStrictEqual(plan.value.manifest, project.manifest))
    {
      const savedManifest = await saveManifest({ folderPath: project.folderPath, manifest: plan.value.manifest });

      if (!savedManifest.success)
      {
        return savedManifest;
      }
    }

    if (lockfileChanged)
    {
      const savedLockfile = await saveLockfile({
        projectFolderPath: project.folderPath,
        lockfile: plan.value.lockfile,
      });

      if (!savedLockfile.success)
      {
        return savedLockfile;
      }
    }

    return {
      success: true,
      value: { replaced: inputs.value, plan: plan.value, lockfileChanged: lockfileChanged },
    };
  }
};
