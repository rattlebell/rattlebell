import type { Stats } from 'node:fs';
import type { Readable } from 'node:stream';

import { chmod, lstat, mkdir, readdir, readlink, symlink } from 'node:fs/promises';
import { join } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';
import type { Integrity } from '@rattlebell/contract/versions';

import { compilerArchiveRules } from '@rattlebell/archive/compiler-archive-rules';
import { formatCompilerKey } from '@rattlebell/contract/compilers';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import type { StoreFolders } from './unpacked-archive-store.ts';

import { attemptFileSystemCall, linkFileOrCopy, loadFreeDiskBytes } from './file-system.ts';
import { createUnpackedArchiveStore } from './unpacked-archive-store.ts';

// The build part of a release alone, enough to build a project.
export type LockedBuild = LockedCompilerToolchain & { proofKitIntegrity: null; };

// A whole release, its build part and its proof kit.
export type LockedRelease = LockedCompilerToolchain & { proofKitIntegrity: Integrity; };

type ArchiveAddition<TKey> = {
  key: TKey;
  // Verified against the integrity the key names, and consumed whatever the add answers.
  archive: Readable;
  expectedSizeBytes: number;
};

// The global store of the releases of Rattle. A key without a proof kit names the folder of the build part, one with it
// the folder of the whole release; each folder is complete or absent.
export type CompilerStore = Pick<StoreFolders<LockedCompilerToolchain>, 'has' | 'getFolderPath'> & {
  addBuild: (addition: ArchiveAddition<LockedBuild>) => Promise<BellResult<{ folderPath: string; }>>;
  // The build part of the release stands in the store already: the folder of the release shares its files.
  addProofKit: (addition: ArchiveAddition<LockedRelease>) => Promise<BellResult<{ folderPath: string; }>>;
};

export const COMPILERS_FOLDER_NAME = 'compilers';

export const toLockedBuild = (toolchain: LockedCompilerToolchain): LockedBuild =>
{
  return { ...toolchain, proofKitIntegrity: null };
};

const toCompilerFolderPath = (key: LockedCompilerToolchain): string =>
{
  const digests = [key.buildIntegrity, key.proofKitIntegrity]
    .filter((integrity) => integrity !== null)
    .map((integrity) => integrityToHexDigest(integrity));

  return join(formatCompilerKey(key.compiler), digests.join('-'));
};

const createSameLink = async (sourcePath: string, targetPath: string): Promise<BellResult<null>> =>
{
  return attemptFileSystemCall({
    action: `create the link of ${sourcePath} at`,
    path: targetPath,
    call: async () =>
    {
      await symlink(await readlink(sourcePath), targetPath);

      return null;
    },
  });
};

const createSameFolder = async (params: {
  sourcePath: string;
  sourceStats: Stats;
  targetPath: string;
}): Promise<BellResult<null>> =>
{
  const created = await attemptFileSystemCall({
    action: 'create the folder',
    path: params.targetPath,
    call: async () =>
    {
      await mkdir(params.targetPath);
      // The umask narrows the mode mkdir takes. The write right lets the folder fill; the store removes it again.
      await chmod(params.targetPath, params.sourceStats.mode | 0o200);

      return null;
    },
  });

  return created.success ? linkFolderContent(params.sourcePath, params.targetPath) : created;
};

const linkEntry = async (sourcePath: string, targetPath: string): Promise<BellResult<null>> =>
{
  const stats = await attemptFileSystemCall({
    action: 'read the type of',
    path: sourcePath,
    call: () => lstat(sourcePath),
  });

  if (!stats.success)
  {
    return stats;
  }

  if (stats.value.isSymbolicLink())
  {
    return createSameLink(sourcePath, targetPath);
  }

  if (stats.value.isDirectory())
  {
    return createSameFolder({ sourcePath: sourcePath, sourceStats: stats.value, targetPath: targetPath });
  }

  return linkFileOrCopy({ sourcePath: sourcePath, targetPath: targetPath });
};

// Puts what the source folder holds into the target folder, which stands and holds no entry of the same name.
const linkFolderContent = async (sourceFolderPath: string, targetFolderPath: string): Promise<BellResult<null>> =>
{
  const names = await attemptFileSystemCall({
    action: 'list the folder',
    path: sourceFolderPath,
    call: () => readdir(sourceFolderPath),
  });

  if (!names.success)
  {
    return names;
  }

  for (const name of names.value)
  {
    const linked = await linkEntry(join(sourceFolderPath, name), join(targetFolderPath, name));

    if (!linked.success)
    {
      return linked;
    }
  }

  return { success: true, value: null };
};

export const createCompilerStore = (rootFolderPath: string): CompilerStore =>
{
  const builds = createUnpackedArchiveStore<LockedCompilerToolchain>({
    rootFolderPath: rootFolderPath,
    rules: compilerArchiveRules.build,
    toRelativeFolderPath: toCompilerFolderPath,
    loadFreeDiskBytes: loadFreeDiskBytes,
  });
  const releases = createUnpackedArchiveStore<LockedRelease>({
    rootFolderPath: rootFolderPath,
    rules: compilerArchiveRules['proof-kit'],
    toRelativeFolderPath: toCompilerFolderPath,
    loadFreeDiskBytes: loadFreeDiskBytes,
  });

  return {
    has: builds.has,
    getFolderPath: builds.getFolderPath,
    addBuild: (addition) =>
    {
      return builds.add({ ...addition, expectedIntegrity: addition.key.buildIntegrity });
    },
    addProofKit: (addition) =>
    {
      const buildFolderPath = builds.getFolderPath(toLockedBuild(addition.key));

      return releases.add({
        ...addition,
        expectedIntegrity: addition.key.proofKitIntegrity,
        prepareTree: (treeFolderPath) => linkFolderContent(buildFolderPath, treeFolderPath),
      });
    },
  };
};
