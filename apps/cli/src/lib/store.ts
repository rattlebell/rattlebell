import type { Stats } from 'node:fs';
import type { Readable } from 'node:stream';

import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, readdir, realpath, rename, rmdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import type { CapabilityReading } from '@rattlebell/contract/capabilities';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Integrity, Version } from '@rattlebell/contract/versions';

import type { KnownProof } from '../resolve/known-proof.ts';
import type { CompilerCommandText } from '../toolchain/host.ts';
import type { LockedRegistryVersion } from './locked-packages.ts';

import { sha256HexToIntegrity } from '@rattlebell/archive/integrity';
import { packageArchiveRules } from '@rattlebell/archive/rules';
import { capabilityReadingSchema } from '@rattlebell/contract/capabilities';
import { packageNameSchema } from '@rattlebell/contract/names';
import { integrityToHexDigest, sha256HexDigestExpression, versionSchema } from '@rattlebell/contract/versions';

import { knownProofSchema } from '../resolve/known-proof.ts';
import {
  attemptFileSystemCall,
  attemptFileSystemCallTolerating,
  closeFolderIfCanBePrivate,
  createFolder,
  deleteEntry,
  deleteFolder,
  listFolderEntries,
  loadEntryStats,
  loadFreeDiskBytes,
  loadLinkTarget,
  loadRealPath,
  saveLink,
} from './file-system.ts';
import { runInClaimedFolder } from './folder-claim.ts';
import { loadJsonFile, saveJsonFileInPrivateFolder } from './json-file.ts';
import { createUnpackedArchiveStore, moveStoreFolderAside } from './unpacked-archive-store.ts';

declare const recordNameBrand: unique symbol;

// The name of a record of .projects/: the sha256 hex digest of the realpath of its project.
export type RecordName = string & { [recordNameBrand]: true; };

declare const remainsFolderNameBrand: unique symbol;

// The name of a .prune-<uuid> folder, the remains of an interrupted prune.
export type RemainsFolderName = string & { [remainsFolderNameBrand]: true; };

// What the compiler read of a package version, which holds for the sources the text names alone.
export type CapabilityReadingKey = LockedRegistryVersion & {
  sourcesText: string;
};

// What the name of a version folder says. The integrity is null for a folder of the layout before the integrity named
// the folder: no install reads it, so a prune removes it once no link of an earlier install reaches it.
export type StoredVersion = {
  version: Version;
  integrity: Integrity | null;
};

// A version folder of the store; realFolderPath is its realpath, by which a link names it.
type StoredEntryVersion = StoredVersion & {
  kind: 'version';
  name: PackageName;
  realFolderPath: string;
};

// What an interrupted prune left in a name folder: a .prune-<uuid> folder, never linked.
type StoredEntryRemains = {
  kind: 'remains';
  name: PackageName;
  folderName: RemainsFolderName;
};

export type StoredEntry = StoredEntryVersion | StoredEntryRemains;

// A record of .projects/; projectFolderPath is the target its back link names.
type LinkedProjectPresent = {
  kind: 'present';
  recordName: RecordName;
  projectFolderPath: string;
};

export type LinkedProjectGone = {
  kind: 'gone';
  recordName: RecordName;
  projectFolderPath: string;
};

export type LinkedProject = LinkedProjectPresent | LinkedProjectGone;

type BuildTargetEnding = '' | '-aarch64-darwin';

// A folder a command keeps between its runs. Each kind is built in one place, so every call that takes a folder names
// the same holder for it.
export type ProjectWorkFolder = {
  // Below the work folders of the project.
  name:
    | 'prove'
    | 'lint'
    | 'strength'
    | 'test'
    | 'mutate'
    | 'contracts'
    | 'docs'
    | `dependency-docs/${PackageName}`
    | `build${BuildTargetEnding}`
    | `dependency-build${BuildTargetEnding}/${PackageName}`;
  // The call project-busy names as the one that holds the folder, since nothing records which call that is.
  holderText: string;
};

// The global store of unpacked packages, shared by every project of the user, one folder per version and integrity its
// archive was checked against. So a version the store holds from another registry, with other bytes, is never taken for
// the one a lockfile pins.
export type PackageStore = {
  rootFolderPath: string;
  has: (key: LockedRegistryVersion) => Promise<boolean>;
  // Unpacks the archive into the store after its integrity holds; the folder of the version appears whole or not at all.
  // Consumes the archive stream whatever it answers: a stream it does not read, it destroys.
  add: (params: {
    name: PackageName;
    version: Version;
    archive: Readable;
    expectedIntegrity: Integrity;
    // With true, the store closes itself to other users before it takes the package.
    canBePrivate: boolean;
  }) => Promise<BellResult<{ folderPath: string; }>>;
  getPackageFolderPath: (key: LockedRegistryVersion) => string;
  // Takes a whole tree just unpacked by add in a fresh store on the same volume, for the identical key.
  restorePackage: (params: {
    key: LockedRegistryVersion;
    checkedFolderPath: string;
    // As for add.
    canBePrivate: boolean;
  }) => Promise<BellResult<null>>;
  // Records the project by a back link to its realpath, so a prune reads the links of the project.
  saveLinkedProject: (projectFolderPath: string) => Promise<BellResult<null>>;
  loadLinkedProjects: () => Promise<BellResult<LinkedProject[]>>;
  // Deletes the record and the work folders of the project with the claims of their runs. A record already gone counts as deleted.
  deleteLinkedProject: (project: LinkedProjectGone) => Promise<BellResult<null>>;
  // Lends the kept folder of a command to one run; a second one meanwhile ends with project-busy and never starts.
  // Records the project, so a prune deletes the folder with it. The folder stands in the store, for the user alone,
  // because a clone can bring files into a project, and a run trusts what it finds in its work folder.
  runInProjectWorkFolder: <T>(params: {
    projectFolderPath: string;
    workFolder: ProjectWorkFolder;
    // The command of this run, which the fix of project-busy runs again.
    commandText: CompilerCommandText;
    run: (workFolderPath: string) => Promise<BellResult<T>>;
  }) => Promise<BellResult<T>>;
  // The answers bell keeps of an earlier proof of the project; null where it keeps none it can read.
  loadKnownProof: (projectFolderPath: string) => Promise<KnownProof | null>;
  // Replaces the one kept before. Records the project, so a prune deletes the file with its work folders.
  saveKnownProof: (projectFolderPath: string, knownProof: KnownProof) => Promise<BellResult<null>>;
  // null where the store keeps none for these sources that it can read.
  loadCapabilityReading: (key: CapabilityReadingKey) => Promise<CapabilityReading | null>;
  // Kept until the version is deleted, also where the store does not hold the version.
  saveCapabilityReading: (key: CapabilityReadingKey, reading: CapabilityReading) => Promise<BellResult<null>>;
  loadStoredEntries: () => Promise<BellResult<StoredEntry[]>>;
  // The bytes of the regular files and links below the folder, by lstat, following no link.
  // Null if another prune has already moved it away.
  measureStoredEntry: (entry: StoredEntry) => Promise<BellResult<number | null>>;
  // The readings of a version go first. Then it moves to a .prune-<uuid> folder beside it, so its place is empty or
  // whole; then that folder goes, and the name folder once it is empty.
  deleteStoredEntry: (entry: StoredEntry) => Promise<BellResult<'deleted' | 'gone'>>;
};

export const STORE_FOLDER_NAME = 'store';

const PRUNE_FOLDER_PREFIX = '.prune-';

// Dot names, which no package name can take, so they never meet a name folder.
const LINKED_PROJECTS_FOLDER_NAME = '.projects';
const WORK_FOLDERS_FOLDER_NAME = '.work';
const CAPABILITY_READINGS_FOLDER_NAME = '.capabilities';

const KNOWN_PROOF_FILE_NAME = 'known-proof.json';

const pruneFolderNameExpression = /^\.prune-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

const upperCaseLetterExpression = /[A-Z]/gu;

const encodedUpperCaseLetterExpression = /!([a-z])/gu;

// A version holds no build metadata, so + never occurs in it and ends it in a folder name.
const INTEGRITY_SEPARATOR = '+';

// Semver keeps 1.0.0-Alpha and 1.0.0-alpha apart while APFS and NTFS fold case, so each upper-case letter
// becomes ! and its lower-case letter, as in the module cache of Go; ! never occurs in a semver string. The integrity
// follows in hex, as in the store of toolchains, because base64 holds `/` and differs by case.
const toVersionFolderName = (version: Version, integrity: Integrity | null): string =>
{
  const versionText = version.replace(upperCaseLetterExpression, (letter) =>
  {
    return `!${letter.toLowerCase()}`;
  });

  return integrity === null ? versionText : `${versionText}${INTEGRITY_SEPARATOR}${integrityToHexDigest(integrity)}`;
};

// Null for a folder name toVersionFolderName gives no version, such as 1.0.0-Alpha, whose version lives at 1.0.0-!alpha.
// A name without an integrity is a folder of the layout before the integrity named the folder.
export const fromVersionFolderName = (folderName: string): StoredVersion | null =>
{
  const separatorIndex = folderName.indexOf(INTEGRITY_SEPARATOR);
  const versionText = separatorIndex === -1 ? folderName : folderName.slice(0, separatorIndex);
  const hexDigest = separatorIndex === -1 ? null : folderName.slice(separatorIndex + INTEGRITY_SEPARATOR.length);

  if (hexDigest !== null && !sha256HexDigestExpression.test(hexDigest))
  {
    return null;
  }

  const decoded = versionText.replace(encodedUpperCaseLetterExpression, (_, letter: string) =>
  {
    return letter.toUpperCase();
  });
  const parsed = versionSchema.safeParse(decoded);

  if (!parsed.success)
  {
    return null;
  }

  const integrity = hexDigest === null ? null : sha256HexToIntegrity(hexDigest);

  return toVersionFolderName(parsed.data, integrity) === folderName
    ? { version: parsed.data, integrity: integrity }
    : null;
};

// The reverse of getPackageFolderPath for the store of any RATTLEBELL_HOME; null for a folder that stands elsewhere, such
// as a copy of a version folder, or below another name.
export const fromPackageFolderPath = (folderPath: string, name: string): StoredVersion | null =>
{
  const nameFolderPath = dirname(folderPath);

  if (basename(nameFolderPath) !== name || basename(dirname(nameFolderPath)) !== STORE_FOLDER_NAME)
  {
    return null;
  }

  return fromVersionFolderName(basename(folderPath));
};

export const isRecordName = (text: string): text is RecordName =>
{
  return sha256HexDigestExpression.test(text);
};

export const isRemainsFolderName = (text: string): text is RemainsFolderName =>
{
  return pruneFolderNameExpression.test(text);
};

const computeTextHexDigest = (text: string): string =>
{
  return createHash('sha256').update(text).digest('hex');
};

const toRecordName = (realProjectFolderPath: string): RecordName =>
{
  const digest = computeTextHexDigest(realProjectFolderPath);

  if (!isRecordName(digest))
  {
    throw new Error(`The sha256 hex digest ${digest} is no record name.`);
  }

  return digest;
};

const buildRemainsFolderName = (): RemainsFolderName =>
{
  const folderName = `${PRUNE_FOLDER_PREFIX}${randomUUID()}`;

  if (!isRemainsFolderName(folderName))
  {
    throw new Error(`The folder name ${folderName} of a random uuid is no remains folder name.`);
  }

  return folderName;
};

const loadRealFolderStats = async (folderPath: string): Promise<BellResult<Stats>> =>
{
  const stats = await attemptFileSystemCall({
    action: 'read the type of',
    path: folderPath,
    call: () => lstat(folderPath),
  });

  if (!stats.success)
  {
    return stats;
  }

  if (!stats.value.isDirectory())
  {
    return {
      success: false,
      error: {
        code: 'file-system-failed',
        message:
          `rattlebell expected a folder at ${folderPath} in its store, but found a link or a file there, which it leaves untouched.`,
        fix:
          `Move ${folderPath} out of the store, keeping what it reaches if it is needed, then run the same bell command again.`,
      },
    };
  }

  return stats;
};

const measureTreeBytes = async (entryPath: string): Promise<BellResult<number>> =>
{
  const stats = await attemptFileSystemCall({
    action: 'read the size of',
    path: entryPath,
    call: () => lstat(entryPath),
  });

  if (!stats.success)
  {
    return stats;
  }

  if (!stats.value.isDirectory())
  {
    return { success: true, value: stats.value.isFile() || stats.value.isSymbolicLink() ? stats.value.size : 0 };
  }

  const names = await attemptFileSystemCall({
    action: 'list the folder',
    path: entryPath,
    call: () => readdir(entryPath),
  });

  if (!names.success)
  {
    return names;
  }

  let totalBytes = 0;

  for (const name of names.value)
  {
    const bytes = await measureTreeBytes(join(entryPath, name));

    if (!bytes.success)
    {
      return bytes;
    }

    totalBytes += bytes.value;
  }

  return { success: true, value: totalBytes };
};

// A second prune can move the whole entry between any two reads, even half way down the tree. Only count it as
// gone if its own place is empty. A file, a link or an unreadable folder there still needs the original error.
const withStoredFolder = async <T>(
  folderPath: string,
  run: (stats: Stats) => Promise<BellResult<T>>,
): Promise<BellResult<T | null>> =>
{
  const stats = await loadRealFolderStats(folderPath);
  const result = stats.success ? await run(stats.value) : stats;

  if (result.success)
  {
    return result;
  }

  const current = await loadEntryStats(folderPath);

  return current.success && current.value === null ? { success: true, value: null } : result;
};

// A folder that still holds an entry stays.
const deleteEmptyFolder = async (folderPath: string): Promise<BellResult<null>> =>
{
  const deleted = await attemptFileSystemCallTolerating({
    action: 'delete the folder',
    path: folderPath,
    toleratedSystemCodes: ['ENOTEMPTY', 'ENOENT'],
    call: () => rmdir(folderPath),
  });

  return deleted.success ? { success: true, value: null } : deleted;
};

const loadLinkedProject = async (
  recordPath: string,
  recordName: RecordName,
): Promise<BellResult<LinkedProject | null>> =>
{
  // Null here means the record went since the listing.
  const target = await loadLinkTarget(recordPath);

  if (!target.success)
  {
    return target;
  }

  if (target.value === null)
  {
    return { success: true, value: null };
  }

  const projectFolderPath = await attemptFileSystemCallTolerating({
    action: 'resolve the project folder of the record',
    path: recordPath,
    toleratedSystemCodes: ['ENOENT', 'ENOTDIR'],
    call: () => realpath(recordPath),
  });

  if (!projectFolderPath.success)
  {
    return projectFolderPath;
  }

  if (projectFolderPath.value === null)
  {
    return { success: true, value: { kind: 'gone', recordName: recordName, projectFolderPath: target.value } };
  }

  return {
    success: true,
    value: { kind: 'present', recordName: recordName, projectFolderPath: projectFolderPath.value },
  };
};

export const createPackageStore = (rootFolderPath: string): PackageStore =>
{
  const versions = createUnpackedArchiveStore<LockedRegistryVersion>({
    rootFolderPath: rootFolderPath,
    rules: packageArchiveRules,
    toRelativeFolderPath: (key) =>
    {
      return join(key.name, toVersionFolderName(key.version, key.integrity));
    },
    loadFreeDiskBytes: loadFreeDiskBytes,
  });
  const getPackageFolderPath = versions.getFolderPath;

  const linkedProjectsFolderPath = join(rootFolderPath, LINKED_PROJECTS_FOLDER_NAME);

  const getWorkFoldersPath = (recordName: RecordName): string =>
  {
    return join(rootFolderPath, WORK_FOLDERS_FOLDER_NAME, recordName);
  };

  const saveProjectRecord = async (projectFolderPath: string): Promise<BellResult<RecordName>> =>
  {
    const realProjectFolderPath = await attemptFileSystemCall({
      action: 'resolve the project folder',
      path: projectFolderPath,
      call: () => realpath(projectFolderPath),
    });

    if (!realProjectFolderPath.success)
    {
      return realProjectFolderPath;
    }

    const created = await createFolder({ folderPath: linkedProjectsFolderPath });

    if (!created.success)
    {
      return created;
    }

    const recordName = toRecordName(realProjectFolderPath.value);
    // An interrupted call leaves its dot link behind, which loadLinkedProjects skips.
    const saved = await saveLink({
      linkPath: join(linkedProjectsFolderPath, recordName),
      targetPath: realProjectFolderPath.value,
    });

    return saved.success ? { success: true, value: recordName } : saved;
  };

  const saveLinkedProject = async (projectFolderPath: string): Promise<BellResult<null>> =>
  {
    const recordName = await saveProjectRecord(projectFolderPath);

    return recordName.success ? { success: true, value: null } : recordName;
  };

  const runInProjectWorkFolder: PackageStore['runInProjectWorkFolder'] = async (params) =>
  {
    const recordName = await saveProjectRecord(params.projectFolderPath);

    if (!recordName.success)
    {
      return recordName;
    }

    const workFolderPath = join(getWorkFoldersPath(recordName.value), params.workFolder.name);
    const created = await createFolder({ folderPath: workFolderPath, mode: 0o700 });

    if (!created.success)
    {
      return created;
    }

    const realWorkFolderPath = await loadRealPath(workFolderPath);

    if (!realWorkFolderPath.success)
    {
      return realWorkFolderPath;
    }

    return runInClaimedFolder({
      folderPath: realWorkFolderPath.value,
      held: {
        code: 'project-busy',
        holderClause: `Another \`${params.workFolder.holderText}\` works on this project`,
        rerunText: `\`${params.commandText}\``,
      },
      run: () => params.run(realWorkFolderPath.value),
    });
  };

  const getKnownProofFilePath = (recordName: RecordName): string =>
  {
    return join(getWorkFoldersPath(recordName), KNOWN_PROOF_FILE_NAME);
  };

  const loadKnownProof = async (projectFolderPath: string): Promise<KnownProof | null> =>
  {
    const realProjectFolderPath = await loadRealPath(projectFolderPath);

    if (!realProjectFolderPath.success)
    {
      return null;
    }

    const file = await loadJsonFile({
      filePath: getKnownProofFilePath(toRecordName(realProjectFolderPath.value)),
      schema: knownProofSchema,
    });

    return file.kind === 'parsed' ? file.value : null;
  };

  const saveKnownProof = async (projectFolderPath: string, knownProof: KnownProof): Promise<BellResult<null>> =>
  {
    const recordName = await saveProjectRecord(projectFolderPath);

    if (!recordName.success)
    {
      return recordName;
    }

    return saveJsonFileInPrivateFolder({ filePath: getKnownProofFilePath(recordName.value), value: knownProof });
  };

  const getCapabilityReadingsFolderPath = (stored: StoredVersion & { name: PackageName; }): string =>
  {
    return join(
      rootFolderPath,
      CAPABILITY_READINGS_FOLDER_NAME,
      stored.name,
      toVersionFolderName(stored.version, stored.integrity),
    );
  };

  const getCapabilityReadingFilePath = (key: CapabilityReadingKey): string =>
  {
    return join(getCapabilityReadingsFolderPath(key), `${computeTextHexDigest(key.sourcesText)}.json`);
  };

  const loadCapabilityReading = async (key: CapabilityReadingKey): Promise<CapabilityReading | null> =>
  {
    const file = await loadJsonFile({ filePath: getCapabilityReadingFilePath(key), schema: capabilityReadingSchema });

    return file.kind === 'parsed' ? file.value : null;
  };

  const saveCapabilityReading = async (
    key: CapabilityReadingKey,
    reading: CapabilityReading,
  ): Promise<BellResult<null>> =>
  {
    return saveJsonFileInPrivateFolder({ filePath: getCapabilityReadingFilePath(key), value: reading });
  };

  const deleteCapabilityReadings = async (stored: StoredVersion & { name: PackageName; }): Promise<BellResult<null>> =>
  {
    const readingsFolderPath = getCapabilityReadingsFolderPath(stored);
    const deleted = await deleteFolder(readingsFolderPath);

    return deleted.success ? deleteEmptyFolder(dirname(readingsFolderPath)) : deleted;
  };

  const loadLinkedProjects = async (): Promise<BellResult<LinkedProject[]>> =>
  {
    const entries = await listFolderEntries(linkedProjectsFolderPath);

    if (!entries.success)
    {
      return entries;
    }

    const projects: LinkedProject[] = [];

    for (const entry of entries.value.filter((candidate) => candidate.isSymbolicLink()))
    {
      // A dot link an interrupted save left behind is no record.
      if (!isRecordName(entry.name))
      {
        continue;
      }

      const project = await loadLinkedProject(join(linkedProjectsFolderPath, entry.name), entry.name);

      if (!project.success)
      {
        return project;
      }

      if (project.value !== null)
      {
        projects.push(project.value);
      }
    }

    return { success: true, value: projects };
  };

  const deleteLinkedProject = async (project: LinkedProjectGone): Promise<BellResult<null>> =>
  {
    // The record goes last, so an interrupted call leaves no work folder a later prune does not find.
    const workFoldersDeleted = await deleteFolder(getWorkFoldersPath(project.recordName));

    if (!workFoldersDeleted.success)
    {
      return workFoldersDeleted;
    }

    return deleteEntry({
      action: 'delete the record',
      path: join(linkedProjectsFolderPath, project.recordName),
    });
  };

  const loadNameFolderEntries = async (name: PackageName): Promise<BellResult<StoredEntry[]>> =>
  {
    const nameFolderPath = join(rootFolderPath, name);
    // Also empty when the name folder went since the listing of the store.
    const entries = await listFolderEntries(nameFolderPath);

    if (!entries.success)
    {
      return entries;
    }

    const storedEntries: StoredEntry[] = [];

    for (const entry of entries.value.filter((candidate) => candidate.isDirectory()))
    {
      if (isRemainsFolderName(entry.name))
      {
        storedEntries.push({ kind: 'remains', name: name, folderName: entry.name });

        continue;
      }

      const stored = fromVersionFolderName(entry.name);

      if (stored === null)
      {
        continue;
      }

      const versionFolderPath = join(nameFolderPath, entry.name);
      const realFolderPath = await attemptFileSystemCallTolerating({
        action: 'resolve the folder',
        path: versionFolderPath,
        toleratedSystemCodes: ['ENOENT'],
        call: () => realpath(versionFolderPath),
      });

      if (!realFolderPath.success)
      {
        return realFolderPath;
      }

      if (realFolderPath.value !== null)
      {
        storedEntries.push({
          kind: 'version',
          name: name,
          version: stored.version,
          integrity: stored.integrity,
          realFolderPath: realFolderPath.value,
        });
      }
    }

    return { success: true, value: storedEntries };
  };

  // Lists only real folders, so every entry lies inside the store.
  const loadStoredEntries = async (): Promise<BellResult<StoredEntry[]>> =>
  {
    const entries = await listFolderEntries(rootFolderPath);

    if (!entries.success)
    {
      return entries;
    }

    const storedEntries: StoredEntry[] = [];

    for (const entry of entries.value.filter((candidate) => candidate.isDirectory()))
    {
      const name = packageNameSchema.safeParse(entry.name);

      if (!name.success)
      {
        continue;
      }

      const nameFolderEntries = await loadNameFolderEntries(name.data);

      if (!nameFolderEntries.success)
      {
        return nameFolderEntries;
      }

      storedEntries.push(...nameFolderEntries.value);
    }

    return { success: true, value: storedEntries };
  };

  const getStoredEntryFolderPath = (entry: StoredEntry): string =>
  {
    switch (entry.kind)
    {
      case 'version':
      {
        return join(rootFolderPath, entry.name, toVersionFolderName(entry.version, entry.integrity));
      }
      case 'remains':
      {
        return join(rootFolderPath, entry.name, entry.folderName);
      }
    }
  };

  const measureStoredEntry = async (entry: StoredEntry): Promise<BellResult<number | null>> =>
  {
    const folderPath = getStoredEntryFolderPath(entry);

    return withStoredFolder(folderPath, () => measureTreeBytes(folderPath));
  };

  // Moves the version off its place first, so an interrupted delete leaves remains and never a partial version.
  const moveVersionToRemains = async (params: {
    name: PackageName;
    folderPath: string;
    stats: Stats;
  }): Promise<BellResult<string>> =>
  {
    const remainsFolderPath = join(rootFolderPath, params.name, buildRemainsFolderName());
    const moved = await moveStoreFolderAside({
      folderPath: params.folderPath,
      stats: params.stats,
      asideFolderPath: remainsFolderPath,
    });

    if (!moved.success)
    {
      return moved;
    }

    return { success: true, value: remainsFolderPath };
  };

  // Never unpack over a live version. Keep the old folder until the checked one has taken its place.
  const restorePackage: PackageStore['restorePackage'] = async (params) =>
  {
    const closed = await closeFolderIfCanBePrivate({
      folderPath: rootFolderPath,
      canBePrivate: params.canBePrivate,
    });

    if (!closed.success)
    {
      return closed;
    }

    const folderPath = getPackageFolderPath(params.key);
    const parent = dirname(folderPath);
    const created = await createFolder({ folderPath: parent });

    if (!created.success)
    {
      return created;
    }

    const checkedParent = await loadRealFolderStats(parent);

    if (!checkedParent.success)
    {
      return checkedParent;
    }

    return runInClaimedFolder({
      folderPath: folderPath,
      held: {
        code: 'file-system-failed',
        holderClause: 'Another bell is repairing this stored package',
        rerunText: 'the same command',
      },
      run: async () =>
      {
        const fresh = await loadRealFolderStats(params.checkedFolderPath);

        if (!fresh.success)
        {
          return fresh;
        }

        const readings = await deleteCapabilityReadings(params.key);

        if (!readings.success)
        {
          return readings;
        }

        const prior = await withStoredFolder(folderPath, async (stats) =>
        {
          const moved = await moveVersionToRemains({ name: params.key.name, folderPath: folderPath, stats: stats });

          return moved.success ? { success: true, value: { path: moved.value, mode: stats.mode } } : moved;
        });

        if (!prior.success)
        {
          return prior;
        }

        const placed = await moveStoreFolderAside({
          folderPath: params.checkedFolderPath,
          stats: fresh.value,
          asideFolderPath: folderPath,
        });
        const previous = prior.value;

        if (!placed.success)
        {
          if (previous !== null)
          {
            const restored = await attemptFileSystemCall({
              action: `put the previous package back from ${previous.path} at`,
              path: folderPath,
              call: async () =>
              {
                await rename(previous.path, folderPath);
                await chmod(folderPath, previous.mode);
              },
            });

            if (!restored.success)
            {
              return restored;
            }
          }

          return placed;
        }

        const protectedFolder = await attemptFileSystemCall({
          action: 'restore the read-only mode of',
          path: folderPath,
          call: () => chmod(folderPath, fresh.value.mode),
        });

        if (!protectedFolder.success)
        {
          return protectedFolder;
        }

        return previous === null ? { success: true, value: null } : deleteFolder(previous.path);
      },
    });
  };

  // The folder to delete, which stands at the place of no version.
  const vacateStoredEntryPlace = async (params: {
    entry: StoredEntry;
    folderPath: string;
    stats: Stats;
  }): Promise<BellResult<string>> =>
  {
    switch (params.entry.kind)
    {
      case 'version':
      {
        // First, since the remains of an interrupted delete no longer name the version whose readings these are.
        const readingsDeleted = await deleteCapabilityReadings(params.entry);

        if (!readingsDeleted.success)
        {
          return readingsDeleted;
        }

        return moveVersionToRemains({ name: params.entry.name, folderPath: params.folderPath, stats: params.stats });
      }
      case 'remains':
      {
        return { success: true, value: params.folderPath };
      }
    }
  };

  const deleteStoredEntry = async (entry: StoredEntry): Promise<BellResult<'deleted' | 'gone'>> =>
  {
    const folderPath = getStoredEntryFolderPath(entry);
    const remainsFolderPath = await withStoredFolder(folderPath, (stats) =>
    {
      return vacateStoredEntryPlace({ entry: entry, folderPath: folderPath, stats: stats });
    });

    if (!remainsFolderPath.success)
    {
      return remainsFolderPath;
    }

    if (remainsFolderPath.value === null)
    {
      return { success: true, value: 'gone' };
    }

    // From here on the empty place is our own doing. Report any failure cleaning up the remains.
    const deleted = await deleteFolder(remainsFolderPath.value);

    if (!deleted.success)
    {
      return deleted;
    }

    // Another version or the folder of a running install keeps the name folder.
    const cleaned = await deleteEmptyFolder(join(rootFolderPath, entry.name));

    return cleaned.success ? { success: true, value: 'deleted' } : cleaned;
  };

  return {
    rootFolderPath: rootFolderPath,
    has: versions.has,
    add: async (params) =>
    {
      const closed = await closeFolderIfCanBePrivate({
        folderPath: rootFolderPath,
        canBePrivate: params.canBePrivate,
      });

      if (!closed.success)
      {
        params.archive.destroy();

        return closed;
      }

      return versions.add({
        key: { name: params.name, version: params.version, integrity: params.expectedIntegrity },
        archive: params.archive,
        expectedIntegrity: params.expectedIntegrity,
        expectedSizeBytes: null,
      });
    },
    getPackageFolderPath: getPackageFolderPath,
    restorePackage: restorePackage,
    saveLinkedProject: saveLinkedProject,
    loadLinkedProjects: loadLinkedProjects,
    deleteLinkedProject: deleteLinkedProject,
    runInProjectWorkFolder: runInProjectWorkFolder,
    loadKnownProof: loadKnownProof,
    saveKnownProof: saveKnownProof,
    loadCapabilityReading: loadCapabilityReading,
    saveCapabilityReading: saveCapabilityReading,
    loadStoredEntries: loadStoredEntries,
    measureStoredEntry: measureStoredEntry,
    deleteStoredEntry: deleteStoredEntry,
  };
};
