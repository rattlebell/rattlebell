import type { Dirent } from 'node:fs';

import type { PackageEntries } from '../proof-system.ts';

import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { formatAsciiJsonString, holdsPackageManifest } from '@rattlebell/archive/rules';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';

// Every function here throws an error of the file system as it is.

type PackageEntryFound<TEntry> = {
  kind: 'found';
  entry: TEntry;
};

type PackageEntryFault = {
  kind: 'fault';
  fault: string;
};

export type PackageEntry<TEntry> = PackageEntryFound<TEntry> | PackageEntryFault;

export const buildEntryFault = (fault: string): PackageEntryFault =>
{
  return { kind: 'fault', fault: fault };
};

export const listEntries = (folderPath: string): Promise<Dirent[]> =>
{
  return readdir(folderPath, { withFileTypes: true });
};

type FolderEntryBase = {
  name: string;
  // Relative to the package, with a forward slash.
  path: string;
};

export type FolderEntryFile = FolderEntryBase & { kind: 'file'; };

export type FolderEntryFolder = FolderEntryBase & {
  kind: 'folder';
  // What stands directly below it.
  entries: Dirent[];
};

// Never followed.
type FolderEntryLink = FolderEntryBase & { kind: 'link'; };

// A folder with a rattlebell.json of its own, so nothing in it belongs to this package.
type FolderEntryNestedPackage = FolderEntryBase & { kind: 'nested-package'; };

type FolderEntry = FolderEntryFile | FolderEntryFolder | FolderEntryLink | FolderEntryNestedPackage;

const loadFolderEntry = async (params: {
  packageFolderPath: string;
  // Relative to the package.
  path: string;
  entry: Dirent;
}): Promise<FolderEntry | null> =>
{
  const base: FolderEntryBase = { name: params.entry.name, path: params.path };

  if (params.entry.isSymbolicLink())
  {
    return { ...base, kind: 'link' };
  }

  if (params.entry.isDirectory())
  {
    const entries = await listEntries(join(params.packageFolderPath, params.path));

    return holdsPackageManifest(entries)
      ? { ...base, kind: 'nested-package' }
      : { ...base, kind: 'folder', entries: entries };
  }

  return params.entry.isFile() ? { ...base, kind: 'file' } : null;
};

// What stands directly below a folder of the package, in the order of the names and without one that starts with a dot.
// The folder itself, as the one entry, where it is a link or a package of its own; none where it is no folder.
export const loadFolderEntries = async (packageFolderPath: string, folderName: string): Promise<FolderEntry[]> =>
{
  const packageEntry = (await listEntries(packageFolderPath)).find((entry) => entry.name === folderName);
  const folder = packageEntry === undefined
    ? null
    : await loadFolderEntry({ packageFolderPath: packageFolderPath, path: folderName, entry: packageEntry });

  if (folder === null || folder.kind === 'file')
  {
    return [];
  }

  if (folder.kind !== 'folder')
  {
    return [folder];
  }

  const shownEntries = folder.entries
    .filter((entry) => !entry.name.startsWith('.'))
    .toSorted((left, right) => compareCodeUnits(left.name, right.name));
  const folderEntries: FolderEntry[] = [];

  for (const entry of shownEntries)
  {
    const folderEntry = await loadFolderEntry({
      packageFolderPath: packageFolderPath,
      path: `${folderName}/${entry.name}`,
      entry: entry,
    });

    if (folderEntry !== null)
    {
      folderEntries.push(folderEntry);
    }
  }

  return folderEntries;
};

// The folders among them that belong to this package.
export const loadOwnFolders = async (packageFolderPath: string, folderName: string): Promise<FolderEntryFolder[]> =>
{
  const entries = await loadFolderEntries(packageFolderPath, folderName);

  return entries.filter((entry) => entry.kind === 'folder');
};

// What a reader does with a folder that would hold a part of the package and is a package of its own.
export type NestedPackageRule = 'left-alone' | 'refused';

type PackageEntriesParams<TEntry> = {
  packageFolderPath: string;
  folderName: string;
  // Ends the fault of a link, such as `no build and no proof follows one`.
  linkClause: string;
  nestedPackages: NestedPackageRule;
  // null for an entry that is none and looks like none, such as a text for a person.
  readEntry: (entry: FolderEntryFile | FolderEntryFolder) => Promise<PackageEntry<TEntry> | null>;
};

const judgeNestedPackage = (path: string, rule: NestedPackageRule): PackageEntryFault | null =>
{
  switch (rule)
  {
    case 'left-alone':
      return null;
    case 'refused':
      return buildEntryFault(
        `the folder ${
          formatAsciiJsonString(path)
        } holds a ${MANIFEST_FILE_NAME}, so it is a package of its own and no part of this one`,
      );
  }
};

const readFolderEntry = async <TEntry>(
  params: PackageEntriesParams<TEntry>,
  entry: FolderEntry,
): Promise<PackageEntry<TEntry> | null> =>
{
  switch (entry.kind)
  {
    case 'link':
    {
      const pathText = entry.path === params.folderName ? entry.path : formatAsciiJsonString(entry.path);

      return buildEntryFault(`${pathText} is a link, and ${params.linkClause}`);
    }
    case 'nested-package':
      return judgeNestedPackage(entry.path, params.nestedPackages);
    case 'file':
    case 'folder':
      return params.readEntry(entry);
  }
};

// Reads what the entries of one folder of the package are. A link is a fault, whatever it leads to.
export const loadPackageEntries = async <TEntry>(
  params: PackageEntriesParams<TEntry>,
): Promise<PackageEntries<TEntry>> =>
{
  const readEntries: (PackageEntry<TEntry> | null)[] = [];

  for (const entry of await loadFolderEntries(params.packageFolderPath, params.folderName))
  {
    readEntries.push(await readFolderEntry(params, entry));
  }

  return {
    found: readEntries.flatMap((read) => read?.kind === 'found' ? [read.entry] : []),
    faults: readEntries.flatMap((read) => read?.kind === 'fault' ? [read.fault] : []),
  };
};
