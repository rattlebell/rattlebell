import type { PackageName } from '@rattlebell/contract/names';
import type { RattleManifest } from '@rattlebell/contract/rattle-manifest';

import {
  findPackageEntry,
  findProgramCrateName,
  listPackageEntries,
  listPackageNames,
  programNameSchema,
} from '@rattlebell/contract/names';
import { rattleManifestSchema } from '@rattlebell/contract/rattle-manifest';
import { PROGRAMS_FOLDER_NAME } from '@rattlebell/proof-system/package-programs';

import { formatJsonFileText, parseJsonText } from './json-text.ts';

// Relative to the folder of the project. It holds the sources of each crate below the root, each in a folder of its
// crate name, and no author fills it.
export const RATTLE_CRATES_FOLDER_PATH = '.rattlebell/rattle';

// The path of a crate in the manifest bell writes, relative to the folder of the project.
export const getRattleCratePath = (crateName: PackageName, rootName: PackageName): string =>
{
  return crateName === rootName ? '.' : `${RATTLE_CRATES_FOLDER_PATH}/${crateName}`;
};

// A program stands where the author keeps it, under the one name bell gives its crate beside the other crates.
const isProgramCrateOfBell = (manifest: RattleManifest, crateName: PackageName, path: string): boolean =>
{
  const programsPrefix = `${PROGRAMS_FOLDER_NAME}/`;

  if (!path.startsWith(programsPrefix))
  {
    return false;
  }

  const programName = programNameSchema.safeParse(path.slice(programsPrefix.length));
  const otherNames = new Set(listPackageNames(manifest.crates).filter((name) => name !== crateName));

  return programName.success && findProgramCrateName(programName.data, otherNames) === crateName;
};

const hasCrateFoldersOfBell = (manifest: RattleManifest): boolean =>
{
  return findPackageEntry(manifest.crates, manifest.name) !== null
    && listPackageEntries(manifest.crates).every(([name, crate]) =>
    {
      return crate.path === getRattleCratePath(name, manifest.name) || isProgramCrateOfBell(manifest, name, crate.path);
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

// The manifest to write, or null for a file of the author, which stays. Whether an existing file is of bell never rests
// on its version or its packages, so a new version or a first dependency of the project never makes it one of the
// author.
export const decideRattleManifestWrite = (
  // Null where the project holds no file.
  existingText: string | null,
  wanted: RattleManifest,
): RattleManifest | null =>
{
  if (existingText !== null && !isFileOfBell(existingText, wanted))
  {
    return null;
  }

  // The schema answers the keys in its own order, by which isFileOfBell reads the file back.
  return rattleManifestSchema.parse(wanted);
};
