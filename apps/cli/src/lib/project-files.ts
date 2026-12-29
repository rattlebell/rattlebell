import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';

import { isDeepStrictEqual } from 'node:util';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { projectManifestSchema } from '@rattlebell/contract/manifest';

import type { ProjectMove } from '../resolve/project-move.ts';
import type { Project } from './project.ts';

import { buildNotInstalledError } from '../resolve/installed-packages.ts';
import { planProjectMove } from '../resolve/project-move.ts';
import {
  buildProjectLockfileWording,
  loadLockfile,
  loadLockfileOutcome,
  lockfileOutcomeToResult,
  saveLockfile,
} from './lockfile.ts';
import { loadManifest, loadManifestOutcome, loadProject, projectOutcomeToResult, saveManifest } from './project.ts';

export type ProjectFiles = {
  project: Project;
  // null when the project holds none.
  lockfile: LockfileFormat2 | null;
};

export type InstalledProjectFiles = ProjectFiles & {
  lockfile: LockfileFormat2;
};

export type MovedProjectFiles = ProjectFiles & {
  move: ProjectMove;
};

export type ProjectFilesPlan = {
  manifest: ProjectManifest;
  lockfile: LockfileFormat2;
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

// As loadNearestProjectFiles, for a command that also works outside a project, where the answer is null.
export const findNearestProjectFiles = async (startFolderPath: string): Promise<BellResult<ProjectFiles | null>> =>
{
  const files = await loadNearestProjectFiles(startFolderPath);

  return !files.success && files.error.code === 'manifest-not-found' ? { success: true, value: null } : files;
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
      error: buildNotInstalledError({
        message: `The project folder ${project.folderPath} holds no ${LOCKFILE_FILE_NAME}.`,
        projectFolderPath: project.folderPath,
        rerunCommandLine: rerunCommandLine,
      }),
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

// As loadProjectFiles, for the one command that moves a project of bell before 0.9.0 over: a pin of its form counts as
// no pin and a lockfile of its format as none, and move says which of both the files hold.
export const loadProjectFilesToMove = async (folderPath: string): Promise<BellResult<MovedProjectFiles>> =>
{
  const files = planProjectMove({
    manifest: await loadManifestOutcome(folderPath, projectManifestSchema),
    lockfile: await loadLockfileOutcome(folderPath),
  });
  const manifest = projectOutcomeToResult(folderPath, files.manifest);

  if (!manifest.success)
  {
    return manifest;
  }

  const lockfile = lockfileOutcomeToResult(buildProjectLockfileWording(folderPath), files.lockfile);

  if (!lockfile.success)
  {
    return lockfile;
  }

  return {
    success: true,
    value: {
      project: { folderPath: folderPath, manifest: manifest.value },
      lockfile: lockfile.value,
      move: files.move,
    },
  };
};

type ProjectFilesUpdate<TInputs, TPlan> = {
  // The inputs the plan was prepared for, as they stood right before the write.
  previous: TInputs;
  plan: TPlan;
  lockfileChanged: boolean;
};

// For a command that waits for a registry or a download between its read and its write of these files. An edit made
// meanwhile starts a new preparation, also after a failed one, so neither a plan nor a refusal of files that no longer
// stand reaches the caller. Each file is written only when the plan changes it.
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
      value: { previous: inputs.value, plan: plan.value, lockfileChanged: lockfileChanged },
    };
  }
};
