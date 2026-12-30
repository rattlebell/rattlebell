import type { Result } from '@rattlebell/contract/errors';
import type { InternalCrateName } from '@rattlebell/contract/names';

import type { CrateCycle } from './crate/graph.ts';
import type { CrateUse } from './crate/uses.ts';
import type { PackageRules } from './package/rules.ts';
import type { PackageManifest, ProofProjectResult } from './proof-project.ts';
import type { CrateFolder, PackagePrograms, ProofCrate, ProofInternalCrate, ProofProgram } from './proof-system.ts';

import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';

import { formatAsciiJsonString } from '@rattlebell/archive/rules';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { collectEachResult } from '@rattlebell/contract/errors';
import { findSourceExtension } from '@rattlebell/contract/source-language';
import { attemptSystemCall } from '@rattlebell/contract/system-call';

import { orderByUses } from './crate/graph.ts';
import { readCrateUses } from './crate/uses.ts';
import { loadInternalCrateFolders } from './package/internal-crates.ts';
import { loadProgramFolders } from './package/programs.ts';
import { findSourceFolderFilePaths } from './package/sources.ts';
import { buildProofProject, namePackagePrograms, readManifestCrate, SAME_FOLDER_PATH } from './proof-project.ts';
import { isCrateSourcePath } from './source-folders.ts';

// Loads a package, and a project of them, as a proof or a build takes it. An error of the file system is thrown as it is,
// but attemptProofCrate and loadProofProject answer it as `unread`, with the package and the part they could not read.

type PlacedCrateUse = CrateUse & {
  // Relative to the package.
  path: string;
};

// What the sources of one crate of a package name, each once, at its first place, and in the order of the names. A name
// without its folder is left to the compiler, which refuses the source that holds it.
const loadCrateUses = async (params: {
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
    const extension = findSourceExtension(sourcePath);
    // A file of another kind beside the code can hold anything, such as a table the code includes.
    const uses = extension === null ? [] : readCrateUses({
      text: await readFile(join(crateFolderPath, sourcePath), 'utf8'),
      extension: extension,
      names: params.usableNames,
    });

    for (const use of uses)
    {
      if (!usesByName.has(use.name))
      {
        usesByName.set(use.name, { ...use, path: posix.join(params.crate.folderPath, sourcePath) });
      }
    }
  }

  return [...usesByName.values()].toSorted((left, right) => compareCodeUnits(left.name, right.name));
};

const listUsedCrateNames = (uses: PlacedCrateUse[]): InternalCrateName[] =>
{
  return uses.map((use) => use.name);
};

const formatCycleFault = (
  usesByCrateName: Map<InternalCrateName, PlacedCrateUse[]>,
  cycle: CrateCycle<InternalCrateName>,
): string =>
{
  const stepTexts = cycle.names.flatMap((name, i) =>
  {
    const use = usesByCrateName.get(name)?.find((candidate) => candidate.name === cycle.names[i + 1]);

    return use === undefined ? [] : [`${formatAsciiJsonString(use.path)} uses ${use.name} at line ${use.line}`];
  });

  return `the internal crates use each other in a circle: ${stepTexts.join(', ')}`;
};

export type ProofCrateSource = {
  manifest: PackageManifest;
  // Absolute.
  folderPath: string;
  rules: PackageRules;
};

export type ProofProjectUnread = {
  kind: 'unread';
  source: ProofCrateSource;
  part: 'internal-crates' | 'programs';
  // Of the system, such as EACCES.
  code: string;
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
    return loadCrateUses({ packageFolderPath: params.folderPath, crate: crate, usableNames: usableNames });
  };
  const usesByCrateName = new Map<InternalCrateName, PlacedCrateUse[]>();
  const cratesByName = new Map<InternalCrateName, ProofInternalCrate>();

  for (const folder of folders.found)
  {
    const uses = await loadUses(folder, names.filter((name) => name !== folder.name));

    usesByCrateName.set(folder.name, uses);
    cratesByName.set(folder.name, { ...folder, usedCrateNames: listUsedCrateNames(uses) });
  }

  const orderedCrates = orderByUses({
    startCrates: [...cratesByName.values()],
    listUsedNames: (crate) => crate.usedCrateNames,
    findCrate: (name): Result<ProofInternalCrate, never> =>
    {
      const crate = cratesByName.get(name);

      if (crate === undefined)
      {
        throw new Error(`The package holds no internal crate ${name}.`);
      }

      return { success: true, value: crate };
    },
  });

  // Crates in a circle have no order to hand on, and the fault rejects the run before anything reads them.
  if (!orderedCrates.success)
  {
    return {
      ...manifestCrate,
      folderPath: params.folderPath,
      usedCrateNames: [],
      internalCrates: {
        found: [],
        faults: [...folders.faults, formatCycleFault(usesByCrateName, orderedCrates.error)],
      },
    };
  }

  const uses = await loadUses({ folderPath: SAME_FOLDER_PATH, rootFilePath: manifestCrate.rootFilePath }, names);

  return {
    ...manifestCrate,
    folderPath: params.folderPath,
    usedCrateNames: listUsedCrateNames(uses),
    internalCrates: { found: orderedCrates.value, faults: folders.faults },
  };
};

// The programs below bins/ of a package that loadProofCrate loaded, with every fault a build of the package ends with.
export const loadProofPrograms = async (crate: ProofCrate, rules: PackageRules): Promise<PackagePrograms> =>
{
  const folders = await loadProgramFolders(crate.folderPath, rules);
  const names = crate.internalCrates.found.map((internalCrate) => internalCrate.name);
  const found: ProofProgram[] = [];

  for (const folder of folders.found)
  {
    const uses = await loadCrateUses({ packageFolderPath: crate.folderPath, crate: folder, usableNames: names });

    found.push({ ...folder, usedCrateNames: listUsedCrateNames(uses) });
  }

  const { programs } = namePackagePrograms({
    packageName: crate.name,
    rootFilePath: crate.rootFilePath,
    programs: { found: found, faults: folders.faults },
  });

  return programs;
};

const attemptSourceRead = async <T>(params: {
  source: ProofCrateSource;
  part: ProofProjectUnread['part'];
  read: () => Promise<T>;
}): Promise<Result<T, ProofProjectUnread>> =>
{
  const outcome = await attemptSystemCall(params.read);

  return outcome.success
    ? outcome
    : {
      success: false,
      error: { kind: 'unread', source: params.source, part: params.part, code: outcome.error.code },
    };
};

export const attemptProofCrate = (source: ProofCrateSource): Promise<Result<ProofCrate, ProofProjectUnread>> =>
{
  return attemptSourceRead({ source: source, part: 'internal-crates', read: () => loadProofCrate(source) });
};

export type ProofPackage = {
  crate: ProofCrate;
  programs: PackagePrograms;
};

// A package as the root of a project brings it, without the packages it depends on.
export const loadProofPackage = async (source: ProofCrateSource): Promise<Result<ProofPackage, ProofProjectUnread>> =>
{
  const crate = await attemptProofCrate(source);

  if (!crate.success)
  {
    return crate;
  }

  const programs = await attemptSourceRead({
    source: source,
    part: 'programs',
    read: () => loadProofPrograms(crate.value, source.rules),
  });

  return programs.success
    ? { success: true, value: { crate: crate.value, programs: programs.value } }
    : programs;
};

// The packages of a project, whose manifests the caller read before, up to the first one the file system does not let it
// read. The dependencies are every package below the root.
export const loadProofProject = async (params: {
  root: ProofCrateSource;
  dependencies: ProofCrateSource[];
}): Promise<ProofProjectResult | ProofProjectUnread> =>
{
  const dependencies = await collectEachResult(params.dependencies, attemptProofCrate);

  if (!dependencies.success)
  {
    return dependencies.error;
  }

  const root = await loadProofPackage(params.root);

  return root.success
    ? buildProofProject({
      root: root.value.crate,
      programs: root.value.programs,
      dependencies: dependencies.value,
    })
    : root.error;
};
