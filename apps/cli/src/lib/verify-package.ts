import { join } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';

import type { LockedRegistryVersion } from './locked-packages.ts';
import type { TarballFetchContext } from './package-downloads.ts';

import { loadFileIntegrity } from './file-integrity.ts';
import { listFolderEntries, loadEntryStats } from './file-system.ts';
import { fetchTarballIntoStore } from './package-downloads.ts';
import { createPackageStore } from './store.ts';
import { runInStoreWorkFolder } from './work-folder.ts';

type Difference = {
  kind: 'missing' | 'extra' | 'changed';
  // Null for the folder of the package itself.
  path: string | null;
};

export type CheckedPackage = LockedRegistryVersion & {
  // The first difference with the tarball before any repair.
  difference: Difference | null;
  repaired: boolean;
};

type Compared = BellResult<Difference | null>;

const compareFile = async (stored: string, fresh: string, path: string): Promise<Compared> =>
{
  const expected = await loadFileIntegrity(fresh, 'read the unpacked file');

  if (!expected.success)
  {
    return expected;
  }

  const actual = await loadFileIntegrity(stored, 'read the stored file');

  if (!actual.success)
  {
    return actual;
  }

  return { success: true, value: actual.value === expected.value ? null : { kind: 'changed', path: path } };
};

// Compare the names themselves even on a volume where open ignores their case. Only enter real folders.
const compareFolder = async (stored: string, fresh: string, parent: string): Promise<Compared> =>
{
  const expected = await listFolderEntries(fresh);
  if (!expected.success)
  {
    return expected;
  }

  const actual = await listFolderEntries(stored);
  if (!actual.success)
  {
    return actual;
  }

  const remaining = new Map(actual.value.map((entry) => [entry.name, entry]));

  for (const entry of expected.value.toSorted((left, right) => compareCodeUnits(left.name, right.name)))
  {
    const name = entry.name;
    const path = parent === '' ? name : `${parent}/${name}`;
    const found = remaining.get(name);

    if (found === undefined)
    {
      return { success: true, value: { kind: 'missing', path: path } };
    }

    if (!(entry.isDirectory() && found.isDirectory()) && !(entry.isFile() && found.isFile()))
    {
      return { success: true, value: { kind: 'changed', path: path } };
    }

    remaining.delete(name);
    const compare = entry.isDirectory() ? compareFolder : compareFile;
    const compared = await compare(join(stored, name), join(fresh, name), path);

    if (!compared.success || compared.value !== null)
    {
      return compared;
    }
  }

  const [extra] = [...remaining.keys()].sort(compareCodeUnits);

  return {
    success: true,
    value: extra === undefined ? null : { kind: 'extra', path: parent === '' ? extra : `${parent}/${extra}` },
  };
};

const findDifference = async (stored: string, fresh: string): Promise<Compared> =>
{
  const entry = await loadEntryStats(stored);

  if (!entry.success)
  {
    return entry;
  }

  if (entry.value === null || !entry.value.isDirectory())
  {
    return { success: true, value: { kind: entry.value === null ? 'missing' : 'changed', path: null } };
  }

  return compareFolder(stored, fresh, '');
};

// The lockfile pins the compressed bytes. Repacking the stored files need not give the same tarball.
// Unpack the pinned archive in an empty store and keep at most one extra package on disk.
export const verifyStoredPackage = async (params: {
  context: TarballFetchContext;
  version: LockedRegistryVersion;
  repair: boolean;
}): Promise<BellResult<CheckedPackage>> =>
{
  const { context, version } = params;

  return runInStoreWorkFolder<CheckedPackage>({
    store: context.store,
    jobName: 'verify',
    run: async (folderPath) =>
    {
      const fresh = createPackageStore(folderPath);
      const downloaded = await fetchTarballIntoStore({
        context: { ...context, store: fresh },
        tarball: version,
      });

      if (!downloaded.success)
      {
        return downloaded;
      }

      const source = fresh.getPackageFolderPath(version);
      const difference = await findDifference(context.store.getPackageFolderPath(version), source);

      if (!difference.success)
      {
        return difference;
      }

      const repair = params.repair && difference.value !== null;

      if (repair)
      {
        const replaced = await context.store.restorePackage({
          key: version,
          checkedFolderPath: source,
          mayBePrivate: context.registryReading.mayBePrivate(version.name),
        });

        if (!replaced.success)
        {
          return replaced;
        }
      }

      return { success: true, value: { ...version, difference: difference.value, repaired: repair } };
    },
  });
};
