import { lstat, mkdir, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';
import type { RattleManifest } from '@rattlebell/contract/rattle-manifest';
import type { ProofCrate, ProofProject } from '@rattlebell/proof-system/proof-system';

import { RATTLE_MANIFEST_FILE_NAME } from '@rattlebell/contract/rattle-manifest';
import { buildRattleManifest, copyCrateSources, isCrateSourcePath } from '@rattlebell/proof-system/rattle-project';

import type { InstalledProjectFiles } from './project-files.ts';

import { buildInstalledProofProject } from '../resolve/proof-project.ts';
import {
  decideRattleManifestWrite,
  getRattleCratePath,
  RATTLE_CRATES_FOLDER_PATH,
} from '../resolve/rattle-manifest-write.ts';
import { loadLockedCrates } from './crate-manifests.ts';
import {
  attemptFileSystemCall,
  attemptFileSystemCallTolerating,
  createFolder,
  deleteFolderTree,
} from './file-system.ts';
import { saveJsonFile } from './json-file.ts';

export type RattleManifestSave = {
  kind: 'written' | 'unchanged' | 'kept-of-author';
};

const RATTLE_MANIFEST_KEPT_NOTICE =
  `${RATTLE_MANIFEST_FILE_NAME} is not one bell wrote, so it stays as it is, and an editor may not see the installed packages. To let bell write it, delete ${RATTLE_MANIFEST_FILE_NAME} and run \`bell install\`.`;

const BELL_FOLDER_PATH = '.rattlebell';

// One fixed name, so the next call clears what an interrupted one left.
const STAGED_CRATES_FOLDER_PATH = `${RATTLE_CRATES_FOLDER_PATH}.next`;

type ExistingManifest = { kind: 'no-file'; } | { kind: 'file'; text: string; };

// Null where nothing stands. A link, like a folder, is no-file and never followed.
const loadExistingManifest = (manifestPath: string): Promise<BellResult<ExistingManifest | null>> =>
{
  return attemptFileSystemCallTolerating({
    action: 'read',
    path: manifestPath,
    toleratedSystemCodes: ['ENOENT'],
    call: async (): Promise<ExistingManifest> =>
    {
      const stats = await lstat(manifestPath);

      return stats.isFile() ? { kind: 'file', text: await readFile(manifestPath, 'utf8') } : { kind: 'no-file' };
    },
  });
};

// A link in the place of the folder could lead every write out of the project.
const createBellFolder = async (projectFolderPath: string): Promise<BellResult<null>> =>
{
  const folderPath = join(projectFolderPath, BELL_FOLDER_PATH);
  const created = await createFolder({ folderPath: folderPath });

  if (!created.success)
  {
    return created;
  }

  const stats = await attemptFileSystemCall({ action: 'read', path: folderPath, call: () => lstat(folderPath) });

  if (!stats.success)
  {
    return stats;
  }

  if (stats.value.isSymbolicLink())
  {
    return {
      success: false,
      error: {
        code: 'file-system-failed',
        message:
          `${folderPath} is a link, and rattlebell writes the sources for ${RATTLE_MANIFEST_FILE_NAME} into no folder behind a link.`,
        fix: `Delete the link ${folderPath}, then run the same bell command again, which creates the folder.`,
      },
    };
  }

  return { success: true, value: null };
};

const deleteFolder = (folderPath: string): Promise<BellResult<null>> =>
{
  return attemptFileSystemCall({
    action: 'delete the folder',
    path: folderPath,
    call: async () =>
    {
      await deleteFolderTree(folderPath);

      return null;
    },
  });
};

const stageCrateSources = async (crates: ProofCrate[], stagedFolderPath: string): Promise<BellResult<null>> =>
{
  const cleared = await deleteFolder(stagedFolderPath);

  if (!cleared.success)
  {
    return cleared;
  }

  return attemptFileSystemCall({
    action: 'copy the sources of the packages into',
    path: stagedFolderPath,
    call: async () =>
    {
      await mkdir(stagedFolderPath);

      for (const crate of crates)
      {
        await copyCrateSources({
          crate: crate,
          crateFolderPath: join(stagedFolderPath, crate.name),
          isSourcePath: isCrateSourcePath,
        });
      }

      return null;
    },
  });
};

// The old manifest goes before the folders it names, and the new one comes after those it names, so a run that ends
// halfway leaves no manifest, which the next install writes again.
const replaceManifestAndSources = async (params: {
  manifestPath: string;
  manifest: RattleManifest;
  stagedFolderPath: string;
  cratesFolderPath: string;
}): Promise<BellResult<null>> =>
{
  const withdrawn = await attemptFileSystemCall({
    action: 'replace',
    path: params.manifestPath,
    call: () => rm(params.manifestPath, { force: true }),
  });

  if (!withdrawn.success)
  {
    return withdrawn;
  }

  const deleted = await deleteFolder(params.cratesFolderPath);

  if (!deleted.success)
  {
    return deleted;
  }

  const placed = await attemptFileSystemCall({
    action: `move the folder ${params.stagedFolderPath} to`,
    path: params.cratesFolderPath,
    call: () => rename(params.stagedFolderPath, params.cratesFolderPath),
  });

  if (!placed.success)
  {
    return placed;
  }

  return saveJsonFile({ filePath: params.manifestPath, value: params.manifest });
};

// Writes the Rattle.json an editor reads, and beside it the sources of each crate below the root, copied anew on each
// call, because those of a path dependency change without a change of the manifest. A file of an author stays, and with
// it the whole folder.
export const saveRattleManifestFile = async (params: {
  projectFolderPath: string;
  project: ProofProject;
}): Promise<BellResult<RattleManifestSave>> =>
{
  const rootCrate = params.project.crates.at(-1);

  if (rootCrate === undefined)
  {
    throw new Error('A project holds no crate.');
  }

  const manifestPath = join(params.projectFolderPath, RATTLE_MANIFEST_FILE_NAME);
  const existing = await loadExistingManifest(manifestPath);

  if (!existing.success)
  {
    return existing;
  }

  if (existing.value?.kind === 'no-file')
  {
    return { success: true, value: { kind: 'kept-of-author' } };
  }

  const wanted = buildRattleManifest(params.project, (crate) => getRattleCratePath(crate.name, rootCrate.name));
  const write = decideRattleManifestWrite(existing.value?.text ?? null, wanted);

  if (write.kind === 'kept-of-author')
  {
    return { success: true, value: { kind: 'kept-of-author' } };
  }

  const bellFolder = await createBellFolder(params.projectFolderPath);

  if (!bellFolder.success)
  {
    return bellFolder;
  }

  const stagedFolderPath = join(params.projectFolderPath, STAGED_CRATES_FOLDER_PATH);
  const staged = await stageCrateSources(params.project.crates.slice(0, -1), stagedFolderPath);

  if (!staged.success)
  {
    return staged;
  }

  const replaced = await replaceManifestAndSources({
    manifestPath: manifestPath,
    manifest: write.manifest,
    stagedFolderPath: stagedFolderPath,
    cratesFolderPath: join(params.projectFolderPath, RATTLE_CRATES_FOLDER_PATH),
  });

  return replaced.success
    ? { success: true, value: { kind: write.kind === 'write' ? 'written' : 'unchanged' } }
    : replaced;
};

const saveInstalledRattleManifest = async (
  files: InstalledProjectFiles,
): Promise<BellResult<RattleManifestSave>> =>
{
  const installed = await loadLockedCrates(files, 'bell install');

  if (!installed.success)
  {
    return installed;
  }

  const project = buildInstalledProofProject(installed.value);

  return project.success
    ? saveRattleManifestFile({ projectFolderPath: files.project.folderPath, project: project.value })
    : project;
};

// As saveRattleManifestFile, for a project whose links are in place. Only an editor reads the file, so what keeps it
// from being up to date is the text of a notice, else null.
export const updateRattleManifest = async (files: InstalledProjectFiles): Promise<string | null> =>
{
  const saved = await saveInstalledRattleManifest(files);

  if (!saved.success)
  {
    return `${RATTLE_MANIFEST_FILE_NAME} is not up to date, so an editor may not see the installed packages. ${saved.error.message} ${saved.error.fix}`;
  }

  return saved.value.kind === 'kept-of-author' ? RATTLE_MANIFEST_KEPT_NOTICE : null;
};
