import type { PackedArchive } from '@rattlebell/archive/pack';
import type { BellError } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackagePrograms, ProofCrate } from '@rattlebell/proof-system/proof-system';

import { formatAsciiJsonString } from '@rattlebell/archive/rules';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { namePackagePrograms } from '@rattlebell/proof-system/proof-project';

type PackageCrates = {
  crate: ProofCrate;
  // As loadPackagePrograms reads them.
  programs: PackagePrograms;
};

const buildInvalidPackageFolderError = (params: {
  packageName: PackageName;
  faults: string[];
  fix: string;
}): BellError =>
{
  return {
    code: 'invalid-package-folder',
    message: `${formatPackageDisplayName(params.packageName)} is not packed, since the platform would refuse it:
${params.faults.map((fault) => `  ${fault}`).join('\n')}`,
    fix: params.fix,
  };
};

// The refusal of a package with a fault below crates/ or bins/, null for one without.
export const findCrateFaultsRefusal = (params: PackageCrates): BellError | null =>
{
  const { programs } = namePackagePrograms({
    packageName: params.crate.name,
    rootFilePath: params.crate.rootFilePath,
    programs: params.programs,
  });
  const faults = [...params.crate.internalCrates.faults, ...programs.faults];

  return faults.length === 0 ? null : buildInvalidPackageFolderError({
    packageName: params.crate.name,
    faults: faults,
    fix:
      'Fix each fault the message names, then run the command again. An internal crate is a folder such as crates/codec with src/lib.rt, and a program is one such as bins/serve with src/main.rt.',
  });
};

type RootFile = {
  // Relative to the package.
  path: string;
  ownerText: string;
};

const listRootFiles = (params: PackageCrates): RootFile[] =>
{
  return [
    { path: params.crate.rootFilePath, ownerText: 'the package' },
    ...params.crate.internalCrates.found.map((internalCrate) =>
    {
      return {
        path: `${internalCrate.folderPath}/${internalCrate.rootFilePath}`,
        ownerText: `the internal crate ${internalCrate.name}`,
      };
    }),
    ...params.programs.found.map((program) =>
    {
      return {
        path: `${program.folderPath}/${program.rootFilePath}`,
        ownerText: `the program ${program.name}`,
      };
    }),
  ];
};

const formatMissingRootFile = (rootFile: RootFile, nestedPackagePaths: string[]): string =>
{
  const missingText = `the package would lack ${
    formatAsciiJsonString(rootFile.path)
  }, the root file of ${rootFile.ownerText}`;
  const nestedPackagePath = nestedPackagePaths.find((path) => rootFile.path.startsWith(`${path}/`));

  return nestedPackagePath === undefined
    ? missingText
    : `${missingText}, since the folder ${
      formatAsciiJsonString(nestedPackagePath)
    } holds a ${MANIFEST_FILE_NAME} of its own and is left out as another package`;
};

// The refusal of an archive without the root file of a crate of its package, null for one that holds them all.
export const findMissingRootFilesRefusal = (
  params: PackageCrates & { archive: Pick<PackedArchive, 'entryPaths' | 'nestedPackagePaths'>; },
): BellError | null =>
{
  const missingRootFiles = listRootFiles(params).filter((rootFile) =>
  {
    return !params.archive.entryPaths.includes(rootFile.path);
  });

  return missingRootFiles.length === 0 ? null : buildInvalidPackageFolderError({
    packageName: params.crate.name,
    faults: missingRootFiles.map((rootFile) =>
    {
      return formatMissingRootFile(rootFile, params.archive.nestedPackagePaths);
    }),
    fix:
      `Put each file the message names at its path. Where a folder is left out as another package, move that package out of it, or delete its ${MANIFEST_FILE_NAME} if it is none. Then run the command again.`,
  });
};
