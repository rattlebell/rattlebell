import type { Stats } from 'node:fs';

import { lstat, realpath, rmdir, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';
import type { ProgramName } from '@rattlebell/contract/names';
import type { Integrity } from '@rattlebell/contract/versions';

import { sha256HexToIntegrity } from '@rattlebell/archive/integrity';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { programNameSchema } from '@rattlebell/contract/names';
import { integrityToHexDigest, sha256HexDigestExpression } from '@rattlebell/contract/versions';

import type { KeptPrograms } from './kept-programs.ts';
import type { ProgramStore } from './program-store.ts';

import {
  attemptFileSystemCall,
  attemptFileSystemCallTolerating,
  listFolderEntries,
  loadEntryStats,
  loadRealPath,
} from './file-system.ts';

type StoredProgram = {
  name: ProgramName;
  integrity: Integrity;
  path: string;
  stats: Stats;
};

type ProgramPrunePlan = {
  removals: StoredProgram[];
  keptProgramCount: number;
  keptBytes: number;
};

const changedStore = (path: string): BellResult<never> =>
{
  return {
    success: false,
    error: {
      code: 'file-system-failed',
      message: `Cannot safely prune the program store at ${path}. The entry changed or is of an unexpected type.`,
      fix: 'Check the entry and run the same command again.',
    },
  };
};

// Follow a command as the shell does, even through a different spelling of RATTLEBELL_HOME.
const loadCommandTarget = (path: string): Promise<BellResult<string | null>> =>
{
  return attemptFileSystemCallTolerating({
    action: 'resolve the command',
    path: path,
    toleratedSystemCodes: ['ENOENT'],
    call: () => realpath(path),
  });
};

const loadProtectedPaths = async (params: {
  root: string;
  files: StoredProgram[];
  keptPrograms: KeptPrograms;
  commandFolderPath: string;
}): Promise<BellResult<Set<string>>> =>
{
  const records = await params.keptPrograms.loadKeptPackages('prune');

  if (!records.success)
  {
    return records;
  }

  const paths = new Set<string>();
  // Check today's command folder too, in case a command lost its record.
  const commands = new Set(params.files.map((file) => join(params.commandFolderPath, file.name)));

  for (const record of records.value)
  {
    if (!record.keptPackage.success)
    {
      return record.keptPackage;
    }

    for (const command of record.keptPackage.value.commands)
    {
      // An interrupted update can leave the new record beside the old link. Both files must stay.
      paths.add(join(params.root, integrityToHexDigest(command.integrity), command.name));
      commands.add(command.path);
    }
  }

  for (const command of commands)
  {
    const target = await loadCommandTarget(command);

    if (!target.success)
    {
      return target;
    }

    if (target.value !== null)
    {
      paths.add(target.value);
    }
  }

  return { success: true, value: paths };
};

const listPrograms = async (root: string): Promise<BellResult<StoredProgram[]>> =>
{
  const folders = await listFolderEntries(root);

  if (!folders.success)
  {
    return folders;
  }

  const programs: StoredProgram[] = [];

  for (const folder of folders.value)
  {
    // Skip links, work folders and unknown layouts. Never descend past the digest folder.
    if (!folder.isDirectory() || !sha256HexDigestExpression.test(folder.name))
    {
      continue;
    }

    const folderPath = join(root, folder.name);
    const files = await listFolderEntries(folderPath);

    if (!files.success)
    {
      return files;
    }

    for (const file of files.value)
    {
      const name = programNameSchema.safeParse(file.name);

      if (!name.success || !file.isFile())
      {
        continue;
      }

      const path = join(folderPath, file.name);
      const stats = await loadEntryStats(path);

      if (!stats.success)
      {
        return stats;
      }

      if (!stats.value?.isFile() || stats.value.nlink !== 1)
      {
        return changedStore(path);
      }

      programs.push({ name: name.data, integrity: sha256HexToIntegrity(folder.name), path: path, stats: stats.value });
    }
  }

  return {
    success: true,
    value: programs.toSorted((a, b) => compareCodeUnits(a.name, b.name) || compareCodeUnits(a.path, b.path)),
  };
};

export const planProgramPrune = async (params: {
  programs: ProgramStore;
  keptPrograms: KeptPrograms;
  commandFolderPath: string;
}): Promise<BellResult<ProgramPrunePlan>> =>
{
  const folder = await loadEntryStats(params.programs.rootFolderPath);
  const plan: ProgramPrunePlan = { removals: [], keptProgramCount: 0, keptBytes: 0 };

  if (!folder.success)
  {
    return folder;
  }

  if (folder.value === null)
  {
    return { success: true, value: plan };
  }

  if (!folder.value.isDirectory())
  {
    return changedStore(params.programs.rootFolderPath);
  }

  const root = await loadRealPath(params.programs.rootFolderPath);

  if (!root.success)
  {
    return root;
  }

  const files = await listPrograms(root.value);

  if (!files.success)
  {
    return files;
  }

  const protectedPaths = await loadProtectedPaths({
    root: root.value,
    files: files.value,
    keptPrograms: params.keptPrograms,
    commandFolderPath: params.commandFolderPath,
  });

  if (!protectedPaths.success)
  {
    return protectedPaths;
  }

  for (const file of files.value)
  {
    if (protectedPaths.value.has(file.path))
    {
      plan.keptProgramCount += 1;
      plan.keptBytes += file.stats.size;
      continue;
    }

    // Verify every candidate before deleting the first. A plausible name alone cannot identify a program.
    const verified = await params.programs.loadProgram(file);

    if (!verified.success)
    {
      return verified;
    }

    if (verified.value === null)
    {
      return changedStore(file.path);
    }

    plan.removals.push(file);
  }

  return { success: true, value: plan };
};

// Never delete a replacement or a whole tree. A digest may hold another name for the same bytes.
export const deleteStoredProgram = async (file: StoredProgram): Promise<BellResult<null>> =>
{
  const folderPath = dirname(file.path);
  const removed = await attemptFileSystemCall({
    action: 'delete the program',
    path: file.path,
    call: async () =>
    {
      if (!(await lstat(dirname(folderPath))).isDirectory() || !(await lstat(folderPath)).isDirectory())
      {
        return false;
      }

      const current = await lstat(file.path);

      if (
        !current.isFile() || current.dev !== file.stats.dev || current.ino !== file.stats.ino
        || current.ctimeMs !== file.stats.ctimeMs || current.size !== file.stats.size || current.nlink !== 1
      )
      {
        return false;
      }

      await unlink(file.path);

      return true;
    },
  });

  if (!removed.success)
  {
    return removed;
  }

  if (!removed.value)
  {
    return changedStore(file.path);
  }

  // After unlink the bytes are gone. Cleanup of the empty folder is best effort.
  await attemptFileSystemCall({
    action: 'delete the empty folder',
    path: folderPath,
    call: () => rmdir(folderPath),
  });

  return { success: true, value: null };
};
