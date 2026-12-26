import type { PackageName } from '@rattlebell/contract/names';
import type { RattleManifest } from '@rattlebell/contract/rattle-manifest';

import { findPackageEntry, listPackageEntries } from '@rattlebell/contract/names';
import { rattleManifestSchema } from '@rattlebell/contract/rattle-manifest';

import { formatJsonFileText, parseJsonText } from './json-text.ts';

// Relative to the folder of the project. It holds the sources of each crate below the root, each in a folder of its
// crate name, and no author fills it.
export const RATTLE_CRATES_FOLDER_PATH = '.rattlebell/rattle';

type RattleManifestWriteNeeded = {
  kind: 'write';
  // What saveJsonFile takes: the wanted manifest with its keys in the order bell knows its own file by.
  manifest: RattleManifest;
};

type RattleManifestWriteUnchanged = {
  kind: 'unchanged';
  // The one the file holds.
  manifest: RattleManifest;
};

type RattleManifestWriteKept = {
  kind: 'kept-of-author';
};

export type RattleManifestWrite = RattleManifestWriteNeeded | RattleManifestWriteUnchanged | RattleManifestWriteKept;

// The path of a crate in the manifest bell writes, relative to the folder of the project.
export const getRattleCratePath = (crateName: PackageName, rootName: PackageName): string =>
{
  return crateName === rootName ? '.' : `${RATTLE_CRATES_FOLDER_PATH}/${crateName}`;
};

const hasCrateFoldersOfBell = (manifest: RattleManifest): boolean =>
{
  return findPackageEntry(manifest.crates, manifest.name) !== null
    && listPackageEntries(manifest.crates).every(([name, crate]) =>
    {
      return crate.path === getRattleCratePath(name, manifest.name);
    });
};

type RattleManifestCrate = RattleManifest['crates'][keyof RattleManifest['crates']];

const listLibraryDeps = (manifest: RattleManifest, crate: RattleManifestCrate): string[] =>
{
  return crate.deps.filter((dep) => !Object.hasOwn(manifest.crates, dep));
};

// bell gives every crate the same library crates in one order, so those of the wanted root crate stand for all.
const hasLibraryDepsOfBell = (manifest: RattleManifest, wanted: RattleManifest): boolean =>
{
  const wantedRootCrate = findPackageEntry(wanted.crates, wanted.name);
  const libraryDepsOfBell = wantedRootCrate === null ? [] : listLibraryDeps(wanted, wantedRootCrate);

  return listPackageEntries(manifest.crates).every(([, crate]) =>
  {
    const libraryDeps = listLibraryDeps(manifest, crate);

    return libraryDeps.length === libraryDepsOfBell.length
      && libraryDeps.every((dep, index) => dep === libraryDepsOfBell[index]);
  });
};

// Whether bell wrote the file: a setting of the author, a crate he moved, a library crate he added or left out, or a
// byte bell would write otherwise makes it his. The tool of the Foundation writes the same form, so the form alone
// proves nothing.
const isFileOfBell = (text: string, wanted: RattleManifest): boolean =>
{
  const json = parseJsonText(text);

  if (json.kind === 'not-json')
  {
    return false;
  }

  const manifest = rattleManifestSchema.safeParse(json.value);

  return manifest.success
    && formatJsonFileText(manifest.data) === text
    && hasCrateFoldersOfBell(manifest.data)
    && hasLibraryDepsOfBell(manifest.data, wanted);
};

// Whether an existing file is of bell never rests on its version or its packages, so a new version or a first dependency
// of the project never makes it one of the author.
export const decideRattleManifestWrite = (
  // Null where the project holds no file.
  existingText: string | null,
  wanted: RattleManifest,
): RattleManifestWrite =>
{
  if (existingText !== null && !isFileOfBell(existingText, wanted))
  {
    return { kind: 'kept-of-author' };
  }

  // The schema answers the keys in its own order, by which isFileOfBell reads the file back.
  const manifest = rattleManifestSchema.parse(wanted);

  if (existingText === formatJsonFileText(manifest))
  {
    return { kind: 'unchanged', manifest: manifest };
  }

  return { kind: 'write', manifest: manifest };
};
