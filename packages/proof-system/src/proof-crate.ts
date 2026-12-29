import type { Result } from '@rattlebell/contract/errors';
import type { InternalCrateName, PackageName } from '@rattlebell/contract/names';

import type { CrateCycle } from './crate-graph.ts';
import type { CrateUse } from './crate-uses.ts';
import type { PackageRules } from './package-rules.ts';
import type { PackageManifest } from './proof-project.ts';
import type { CrateFolder, PackagePrograms, ProofCrate, ProofInternalCrate, ProofProgram } from './proof-system.ts';

import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { findSourceLanguage } from '@rattlebell/contract/source-language';

import { orderByUses } from './crate-graph.ts';
import { readCrateUses } from './crate-uses.ts';
import { loadInternalCrateFolders } from './internal-crates.ts';
import { formatEntryPath } from './package-entries.ts';
import { loadProgramFolders } from './package-programs.ts';
import { findSourceFolderFilePaths } from './package-sources.ts';
import { readManifestCrate, SAME_FOLDER_PATH } from './proof-project.ts';
import { isCrateSourcePath } from './source-folders.ts';

// Loads a package as a proof or a build takes it. An error of the file system is thrown as it is.

type PlacedCrateUse = CrateUse & {
  // Relative to the package.
  path: string;
};

// What the sources of one crate of a package name, each once, at its first place, and in the order of the names. A name
// without its folder is left to the compiler, which refuses the source that holds it.
const loadCrateUses = async (params: {
  packageName: PackageName;
  packageFolderPath: string;
  crate: Pick<CrateFolder<string>, 'folderPath' | 'rootFilePath'>;
  // Every internal crate of the package but the crate itself, whose own name its proofs hold.
  usableNames: InternalCrateName[];
}): Promise<PlacedCrateUse[]> =>
{
  if (params.usableNames.length === 0)
  {
    return [];
  }

  const crateFolderPath = join(params.packageFolderPath, params.crate.folderPath);
  const filePaths = await findSourceFolderFilePaths(crateFolderPath);
  const sourcePaths = filePaths.filter((filePath) => isCrateSourcePath(params.crate, filePath));
  const usesByName = new Map<InternalCrateName, PlacedCrateUse>();

  for (const sourcePath of sourcePaths.toSorted(compareCodeUnits))
  {
    const language = findSourceLanguage(sourcePath);
    // A file of another kind beside the code can hold anything, such as a table the code includes.
    const uses = language === null ? [] : readCrateUses({
      text: await readFile(join(crateFolderPath, sourcePath), 'utf8'),
      language: language,
      packageName: params.packageName,
    });

    for (const use of uses)
    {
      if (!usesByName.has(use.name))
      {
        usesByName.set(use.name, { ...use, path: posix.join(params.crate.folderPath, sourcePath) });
      }
    }
  }

  return params.usableNames
    .toSorted(compareCodeUnits)
    .map((name) => usesByName.get(name))
    .filter((use) => use !== undefined);
};

const listUsedCrateNames = (uses: PlacedCrateUse[]): InternalCrateName[] =>
{
  return uses.map((use) => use.name);
};

type ScannedInternalCrate = CrateFolder<InternalCrateName> & { uses: PlacedCrateUse[]; };

const formatCycleFault = (
  cratesByName: Map<InternalCrateName, ScannedInternalCrate>,
  cycle: CrateCycle<InternalCrateName>,
): string =>
{
  const stepTexts = cycle.names.flatMap((name, i) =>
  {
    const use = cratesByName.get(name)?.uses.find((candidate) => candidate.name === cycle.names[i + 1]);

    return use === undefined ? [] : [`${formatEntryPath(use.path)} uses ${use.name} at line ${use.line}`];
  });

  return `the internal crates use each other in a circle: ${stepTexts.join(', ')}`;
};

const toInternalCrate = (crate: ScannedInternalCrate): ProofInternalCrate =>
{
  return {
    name: crate.name,
    folderPath: crate.folderPath,
    rootFilePath: crate.rootFilePath,
    usedCrateNames: listUsedCrateNames(crate.uses),
  };
};

export type ProofCrateSource = {
  manifest: PackageManifest;
  // Absolute.
  folderPath: string;
  rules: PackageRules;
};

export const loadProofCrate = async (params: ProofCrateSource): Promise<ProofCrate> =>
{
  const manifestCrate = readManifestCrate(params.manifest);
  const folders = await loadInternalCrateFolders({
    packageName: manifestCrate.name,
    packageFolderPath: params.folderPath,
    rules: params.rules,
  });
  const names = folders.found.map((folder) => folder.name);
  const loadUses = (
    crate: Pick<CrateFolder<string>, 'folderPath' | 'rootFilePath'>,
    usableNames: InternalCrateName[],
  ): Promise<PlacedCrateUse[]> =>
  {
    return loadCrateUses({
      packageName: manifestCrate.name,
      packageFolderPath: params.folderPath,
      crate: crate,
      usableNames: usableNames,
    });
  };
  const cratesByName = new Map<InternalCrateName, ScannedInternalCrate>();

  for (const folder of folders.found)
  {
    const uses = await loadUses(folder, names.filter((name) => name !== folder.name));

    cratesByName.set(folder.name, { ...folder, uses: uses });
  }

  const orderedCrates = orderByUses({
    startCrates: [...cratesByName.values()],
    listUsedNames: (crate) => listUsedCrateNames(crate.uses),
    findCrate: (name): Result<ScannedInternalCrate, never> =>
    {
      const crate = cratesByName.get(name);

      if (crate === undefined)
      {
        throw new Error(`The package holds no internal crate ${name}.`);
      }

      return { success: true, value: crate };
    },
  });

  if (!orderedCrates.success)
  {
    return {
      ...manifestCrate,
      folderPath: params.folderPath,
      usedCrateNames: [],
      internalCrates: {
        found: [],
        faults: [...folders.faults, formatCycleFault(cratesByName, orderedCrates.error)],
      },
    };
  }

  const uses = await loadUses({ folderPath: SAME_FOLDER_PATH, rootFilePath: manifestCrate.rootFilePath }, names);

  return {
    ...manifestCrate,
    folderPath: params.folderPath,
    usedCrateNames: listUsedCrateNames(uses),
    internalCrates: { found: orderedCrates.value.map(toInternalCrate), faults: folders.faults },
  };
};

// The programs below bins/ of a package that loadProofCrate loaded.
export const loadProofPrograms = async (crate: ProofCrate, rules: PackageRules): Promise<PackagePrograms> =>
{
  const folders = await loadProgramFolders(crate.folderPath, rules);
  const names = crate.internalCrates.found.map((internalCrate) => internalCrate.name);
  const programs: ProofProgram[] = [];

  for (const folder of folders.found)
  {
    const uses = await loadCrateUses({
      packageName: crate.name,
      packageFolderPath: crate.folderPath,
      crate: folder,
      usableNames: names,
    });

    programs.push({ ...folder, usedCrateNames: listUsedCrateNames(uses) });
  }

  return { found: programs, faults: folders.faults };
};
