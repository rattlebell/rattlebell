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

// An author chose the path, so no character of it may steer the terminal that shows the fault.
export const formatEntryPath = (path: string): string =>
{
  return formatAsciiJsonString(path);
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

const loadFolderEntry = async (packageFolderPath: string, path: string, entry: Dirent): Promise<FolderEntry | null> =>
{
  const base: FolderEntryBase = { name: entry.name, path: path };

  if (entry.isSymbolicLink())
  {
    return { ...base, kind: 'link' };
  }

  if (entry.isDirectory())
  {
    const entries = await listEntries(join(packageFolderPath, path));

    return holdsPackageManifest(entries)
      ? { ...base, kind: 'nested-package' }
      : { ...base, kind: 'folder', entries: entries };
  }

  return entry.isFile() ? { ...base, kind: 'file' } : null;
};

// What stands directly below a folder of the package, in the order of the names and without one that starts with a dot.
// The kind alone where the folder itself is a link or a package of its own; none where it is no folder.
export const loadFolderEntries = async (
  packageFolderPath: string,
  folderName: string,
): Promise<FolderEntry[] | 'link' | 'nested-package'> =>
{
  const packageEntry = (await listEntries(packageFolderPath)).find((entry) => entry.name === folderName);
  const folder = packageEntry === undefined
    ? null
    : await loadFolderEntry(packageFolderPath, folderName, packageEntry);

  if (folder === null || folder.kind === 'file')
  {
    return [];
  }

  if (folder.kind !== 'folder')
  {
    return folder.kind;
  }

  const shownEntries = folder.entries
    .filter((entry) => !entry.name.startsWith('.'))
    .toSorted((left, right) => compareCodeUnits(left.name, right.name));
  const folderEntries: FolderEntry[] = [];

  for (const entry of shownEntries)
  {
    const folderEntry = await loadFolderEntry(packageFolderPath, `${folderName}/${entry.name}`, entry);

    if (folderEntry !== null)
    {
      folderEntries.push(folderEntry);
    }
  }

  return folderEntries;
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

const buildLinkFault = (pathText: string, linkClause: string): PackageEntryFault =>
{
  return buildEntryFault(`${pathText} is a link, and ${linkClause}`);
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
          formatEntryPath(path)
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
      return buildLinkFault(formatEntryPath(entry.path), params.linkClause);
    case 'nested-package':
      return judgeNestedPackage(entry.path, params.nestedPackages);
    case 'file':
    case 'folder':
      return params.readEntry(entry);
  }
};

const readFolderEntries = async <TEntry>(
  params: PackageEntriesParams<TEntry>,
): Promise<(PackageEntry<TEntry> | null)[]> =>
{
  const folderEntries = await loadFolderEntries(params.packageFolderPath, params.folderName);

  if (folderEntries === 'link')
  {
    return [buildLinkFault(params.folderName, params.linkClause)];
  }

  if (folderEntries === 'nested-package')
  {
    return [judgeNestedPackage(params.folderName, params.nestedPackages)];
  }

  const readEntries: (PackageEntry<TEntry> | null)[] = [];

  for (const entry of folderEntries)
  {
    readEntries.push(await readFolderEntry(params, entry));
  }

  return readEntries;
};

// Reads what the entries of one folder of the package are. A link is a fault, whatever it leads to.
export const loadPackageEntries = async <TEntry>(
  params: PackageEntriesParams<TEntry>,
): Promise<PackageEntries<TEntry>> =>
{
  const readEntries = await readFolderEntries(params);

  return {
    found: readEntries.flatMap((read) => read?.kind === 'found' ? [read.entry] : []),
    faults: readEntries.flatMap((read) => read?.kind === 'fault' ? [read.fault] : []),
  };
};
