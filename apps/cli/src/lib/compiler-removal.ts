import { join } from 'node:path';

import type { CompilerPin, CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import {
  compilerKeySchema,
  compilerKeyToIdentity,
  compilerPinToRelease,
  isCompilerOfRelease,
} from '@rattlebell/contract/compilers';
import { sha256HexDigestExpression } from '@rattlebell/contract/versions';

import { runRemovingToolchain } from './compiler-claims.ts';
import { listFolderEntries, loadEntryStats } from './file-system.ts';
import { PARTIAL_DOWNLOAD_FILE, PARTIAL_DOWNLOAD_PREFIX } from './partial-download.ts';
import { deleteUnpackedFolder } from './unpacked-archive-store.ts';

export type ToolchainFolder = {
  part: 'build' | 'proof-kit';
  folderPath: string;
};

type Removal = {
  rootFolderPath: string;
  pin: CompilerPin;
  target: CompilerTarget;
  onlyProofKit: boolean;
  isDryRun: boolean;
};

// The inverse of toCompilerFolderPath. Neither a work folder nor a file or link belongs to the removal.
const findPart = (name: string): ToolchainFolder['part'] | null =>
{
  const key = name.startsWith(PARTIAL_DOWNLOAD_PREFIX) ? name.slice(PARTIAL_DOWNLOAD_PREFIX.length) : name;
  const digests = key.split('-');

  if (!digests.every((digest) => sha256HexDigestExpression.test(digest)))
  {
    return null;
  }

  return digests.length === 1 ? 'build' : digests.length === 2 ? 'proof-kit' : null;
};

const listToolchainFolders = async (params: Removal): Promise<BellResult<ToolchainFolder[]>> =>
{
  const entries = await listFolderEntries(params.rootFolderPath);

  if (!entries.success)
  {
    return entries;
  }

  const release = compilerPinToRelease(params.pin);
  const folders: ToolchainFolder[] = [];

  for (const entry of entries.value)
  {
    const key = compilerKeySchema.safeParse(entry.name);

    if (!entry.isDirectory() || !key.success)
    {
      continue;
    }

    const compiler = compilerKeyToIdentity(key.data);

    if (compiler.target !== params.target || !isCompilerOfRelease(compiler, release))
    {
      continue;
    }

    const parent = join(params.rootFolderPath, key.data);
    const archives = await listFolderEntries(parent);

    if (!archives.success)
    {
      return archives;
    }

    for (const archive of archives.value)
    {
      const part = findPart(archive.name);

      if (!archive.isDirectory() || part === null || (params.onlyProofKit && part !== 'proof-kit'))
      {
        continue;
      }

      const folderPath = join(parent, archive.name);

      if (archive.name.startsWith(PARTIAL_DOWNLOAD_PREFIX))
      {
        const files = await listFolderEntries(folderPath);

        if (!files.success)
        {
          return files;
        }

        if (files.value.some((entry) => !entry.isFile() || entry.name !== PARTIAL_DOWNLOAD_FILE))
        {
          continue;
        }
      }

      folders.push({ part: part, folderPath: folderPath });
    }
  }

  return { success: true, value: folders.toSorted((a, b) => compareCodeUnits(a.folderPath, b.folderPath)) };
};

const deleteToolchainFolders = async (params: Removal): Promise<BellResult<ToolchainFolder[]>> =>
{
  const folders = await listToolchainFolders(params);

  if (!folders.success)
  {
    return folders;
  }

  for (const folder of folders.value)
  {
    const removed = await deleteUnpackedFolder(folder.folderPath);

    if (!removed.success)
    {
      return removed;
    }
  }

  return folders;
};

export const removeStoredToolchain = async (params: Removal): Promise<BellResult<ToolchainFolder[]>> =>
{
  const root = await loadEntryStats(params.rootFolderPath);

  if (!root.success)
  {
    return root;
  }

  if (root.value === null)
  {
    return { success: true, value: [] };
  }

  if (!root.value.isDirectory())
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: `${params.rootFolderPath} is not a compiler store folder.`,
        fix: 'Check the compilers folder under RATTLEBELL_HOME before removing a toolchain.',
      },
    };
  }

  return params.isDryRun ? listToolchainFolders(params) : runRemovingToolchain({
    ...params,
    run: () => deleteToolchainFolders(params),
  });
};
