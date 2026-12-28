import type { Dirent } from 'node:fs';

import type { PackageEntries } from './proof-system.ts';

import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { formatAsciiJsonString } from '@rattlebell/archive/rules';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';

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

// What stands directly below a folder of the package, without a name that starts with a dot: none where it is no
// folder, and `linked` where it is a link, which is not followed.
export const loadFolderEntries = async (
  packageFolderPath: string,
  folderName: string,
): Promise<Dirent[] | 'linked'> =>
{
  const folderEntry = (await listEntries(packageFolderPath)).find((entry) => entry.name === folderName);

  if (folderEntry?.isSymbolicLink() === true)
  {
    return 'linked';
  }

  if (folderEntry?.isDirectory() !== true)
  {
    return [];
  }

  const entries = await listEntries(join(packageFolderPath, folderName));

  return entries.filter((entry) => !entry.name.startsWith('.'));
};

// Reads what the entries of one folder of the package are. A link is a fault, whatever it leads to.
export const loadPackageEntries = async <TEntry>(params: {
  packageFolderPath: string;
  folderName: string;
  // Ends the fault of a link, such as `no build and no proof follows one`.
  linkClause: string;
  // null for an entry that is none and looks like none, such as a text for a person.
  readEntry: (entry: Dirent) => Promise<PackageEntry<TEntry> | null>;
}): Promise<PackageEntries<TEntry>> =>
{
  const entries = await loadFolderEntries(params.packageFolderPath, params.folderName);

  if (entries === 'linked')
  {
    return { found: [], faults: [`${params.folderName} is a link, and ${params.linkClause}`] };
  }

  const found: TEntry[] = [];
  const faults: string[] = [];

  for (const entry of entries.toSorted((left, right) => compareCodeUnits(left.name, right.name)))
  {
    const read = entry.isSymbolicLink()
      ? buildEntryFault(`${formatEntryPath(`${params.folderName}/${entry.name}`)} is a link, and ${params.linkClause}`)
      : await params.readEntry(entry);

    if (read?.kind === 'found')
    {
      found.push(read.entry);
    }

    if (read?.kind === 'fault')
    {
      faults.push(read.fault);
    }
  }

  return { found: found, faults: faults };
};
