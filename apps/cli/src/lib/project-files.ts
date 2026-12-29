import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';

import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { projectManifestSchema } from '@rattlebell/contract/manifest';

import type { ProjectMove } from '../resolve/project-move.ts';
import type { Project } from './project.ts';

import { buildNotInstalledError } from '../resolve/installed-packages.ts';
import { planProjectMove } from '../resolve/project-move.ts';
import { mergeLockfileConflict } from './lockfile-conflict.ts';
import { loadLockfile, loadLockfileOutcome, lockfileOutcomeToResult, saveLockfile } from './lockfile.ts';
import {
  loadManifest,
  loadManifestOutcome,
  loadProject,
  projectOutcomeToResult,
  runWithProjectWrite,
  saveManifest,
} from './project.ts';

export type ProjectFiles = {
  project: Project;
  // null when the project holds none.
  lockfile: LockfileFormat2 | null;
  // A non-frozen install compares the original conflict again under the project claim before writing.
  conflictText?: string;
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

// Only bell install can resolve a merge or move the files of a project from before bell 0.9.0.
export const loadProjectFilesForInstall = async (
  folderPath: string,
  options: { mayMove: boolean; mayMerge: boolean; },
): Promise<BellResult<MovedProjectFiles>> =>
{
  const original = {
    manifest: await loadManifestOutcome(folderPath, projectManifestSchema),
    lockfile: await loadLockfileOutcome(folderPath),
  };
  const files = options.mayMove
    ? planProjectMove(original)
    : { ...original, move: { oldPin: null, hasOldLockfile: false } };
  const manifest = projectOutcomeToResult(folderPath, files.manifest);

  if (!manifest.success)
  {
    return manifest;
  }

  const conflictText = options.mayMerge ? original.lockfile.conflictText : undefined;
  const lockfile = conflictText === undefined
    ? lockfileOutcomeToResult(folderPath, files.lockfile)
    : mergeLockfileConflict(join(folderPath, LOCKFILE_FILE_NAME), conflictText);

  if (!lockfile.success)
  {
    return lockfile;
  }

  return {
    success: true,
    value: {
      project: { folderPath: folderPath, manifest: manifest.value },
      lockfile: lockfile.value,
      ...(conflictText === undefined ? {} : { conflictText: conflictText }),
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

type UpdateParams<TInputs, TPlan> = {
  loadInputs: () => Promise<BellResult<TInputs>>;
  prepareUpdate: (inputs: TInputs) => Promise<BellResult<TPlan>>;
};

export const wouldChangeLockfile = (previous: ProjectFiles, lockfile: LockfileFormat2): boolean =>
{
  return previous.conflictText !== undefined || !isDeepStrictEqual(previous.lockfile, lockfile);
};

// The manifest first, then the lockfile. Only a file the plan changes is written.
const saveProjectFiles = async (previous: ProjectFiles, plan: ProjectFilesPlan): Promise<BellResult<boolean>> =>
{
  const { project } = previous;

  if (!isDeepStrictEqual(plan.manifest, project.manifest))
  {
    const saved = await saveManifest({ folderPath: project.folderPath, manifest: plan.manifest });

    if (!saved.success)
    {
      return saved;
    }
  }

  const lockfileChanged = wouldChangeLockfile(previous, plan.lockfile);

  if (lockfileChanged)
  {
    const saved = await saveLockfile({ projectFolderPath: project.folderPath, lockfile: plan.lockfile });

    if (!saved.success)
    {
      return saved;
    }
  }

  return { success: true, value: lockfileChanged };
};

// The last read, both writes and the links of an install share a claim. A change during preparation starts it over,
// also for a refusal, so neither a plan nor an error about files that no longer stand reaches the caller.
export const updateProjectFilesAndThen = async <
  TInputs extends ProjectFiles,
  TPlan extends ProjectFilesPlan,
  T,
>(
  params: UpdateParams<TInputs, TPlan> & {
    finish: (update: ProjectFilesUpdate<TInputs, TPlan>) => Promise<BellResult<T>>;
  },
): Promise<BellResult<T>> =>
{
  for (;;)
  {
    const inputs = await params.loadInputs();

    if (!inputs.success)
    {
      return inputs;
    }

    const previous = inputs.value;
    const plan = await params.prepareUpdate(previous);
    // null means to prepare again, once the claim has been given back.
    const apply = async (): Promise<BellResult<{ result: T; } | null>> =>
    {
      const current = await params.loadInputs();

      if (!current.success)
      {
        return current;
      }

      if (!isDeepStrictEqual(current.value, previous))
      {
        return { success: true, value: null };
      }

      if (!plan.success)
      {
        return plan;
      }

      const saved = await saveProjectFiles(previous, plan.value);

      if (!saved.success)
      {
        return saved;
      }

      const finished = await params.finish({ previous: previous, plan: plan.value, lockfileChanged: saved.value });

      return finished.success ? { success: true, value: { result: finished.value } } : finished;
    };
    // A refusal needs no write permission on the project.
    const applied = plan.success ? await runWithProjectWrite(previous.project.folderPath, apply) : await apply();

    if (!applied.success)
    {
      return applied;
    }

    if (applied.value !== null)
    {
      return { success: true, value: applied.value.result };
    }
  }
};

export const updateProjectFiles = <TInputs extends ProjectFiles, TPlan extends ProjectFilesPlan>(
  params: UpdateParams<TInputs, TPlan>,
): Promise<BellResult<ProjectFilesUpdate<TInputs, TPlan>>> =>
{
  return updateProjectFilesAndThen({
    ...params,
    finish: (update) => Promise.resolve({ success: true, value: update }),
  });
};
