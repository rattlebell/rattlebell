import { join } from 'node:path';

import type { CompilerIdentity, CompilerPin, CompilerRelease, CompilerTarget } from '@rattlebell/contract/compilers';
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

export type StoredToolchainFolder = ToolchainFolder & {
  compiler: CompilerIdentity;
  isPartial: boolean;
};

type Removal = {
  rootFolderPath: string;
  pin: CompilerPin;
  target: CompilerTarget;
  onlyProofKit: boolean;
  isDryRun: boolean;
};

// The inverse of toCompilerFolderPath. Work folders, files and links stand outside the list.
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

const readFolders = async (
  rootFolderPath: string,
  selection: { release: CompilerRelease; target: CompilerTarget; onlyProofKit: boolean; } | null,
): Promise<BellResult<StoredToolchainFolder[]>> =>
{
  const entries = await listFolderEntries(rootFolderPath);

  if (!entries.success)
  {
    return entries;
  }

  const folders: StoredToolchainFolder[] = [];

  for (const entry of entries.value)
  {
    const key = compilerKeySchema.safeParse(entry.name);

    if (!entry.isDirectory() || !key.success)
    {
      continue;
    }

    const compiler = compilerKeyToIdentity(key.data);

    if (
      selection !== null && (compiler.target !== selection.target || !isCompilerOfRelease(compiler, selection.release))
    )
    {
      continue;
    }

    const parent = join(rootFolderPath, key.data);
    const archives = await listFolderEntries(parent);

    if (!archives.success)
    {
      return archives;
    }

    for (const archive of archives.value)
    {
      const part = findPart(archive.name);

      if (!archive.isDirectory() || part === null || (selection?.onlyProofKit === true && part !== 'proof-kit'))
      {
        continue;
      }

      const folderPath = join(parent, archive.name);
      const isPartial = archive.name.startsWith(PARTIAL_DOWNLOAD_PREFIX);

      if (isPartial)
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

      folders.push({ part: part, folderPath: folderPath, compiler: compiler, isPartial: isPartial });
    }
  }

  return { success: true, value: folders.toSorted((a, b) => compareCodeUnits(a.folderPath, b.folderPath)) };
};

const listForRemoval = async (params: Removal): Promise<BellResult<ToolchainFolder[]>> =>
{
  const folders = await readFolders(params.rootFolderPath, {
    release: compilerPinToRelease(params.pin),
    target: params.target,
    onlyProofKit: params.onlyProofKit,
  });

  return folders.success
    ? { success: true, value: folders.value.map(({ part, folderPath }) => ({ part: part, folderPath: folderPath })) }
    : folders;
};

const deleteToolchainFolders = async (params: Removal): Promise<BellResult<ToolchainFolder[]>> =>
{
  const folders = await listForRemoval(params);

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

const withCompilerStore = async <T>(
  rootFolderPath: string,
  run: () => Promise<BellResult<T[]>>,
): Promise<BellResult<T[]>> =>
{
  const root = await loadEntryStats(rootFolderPath);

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
        message: `${rootFolderPath} is not a compiler store folder.`,
        fix: 'Check the compilers folder under RATTLEBELL_HOME and try again.',
      },
    };
  }

  return run();
};

export const listStoredToolchainFolders = (rootFolderPath: string): Promise<BellResult<StoredToolchainFolder[]>> =>
{
  return withCompilerStore(rootFolderPath, () => readFolders(rootFolderPath, null));
};

export const removeStoredToolchain = (params: Removal): Promise<BellResult<ToolchainFolder[]>> =>
{
  return withCompilerStore(params.rootFolderPath, () =>
  {
    return params.isDryRun ? listForRemoval(params) : runRemovingToolchain({
      ...params,
      run: () => deleteToolchainFolders(params),
    });
  });
};
