import type { CrateName, LibraryCrateName } from '@rattlebell/contract/names';

import type { PackageCrate } from '../proof-project.ts';
import type { ProofCrate } from '../proof-system.ts';
import type { ToolPath } from './tool-places.ts';

import { buildArtifactFileName } from '@rattlebell/contract/artifact-entry';
import { libraryCrateNameSchema } from '@rattlebell/contract/names';

import { joinToolPath } from './tool-places.ts';

// What the compiler reads of a crate another one uses.
export type CrateInterface = {
  // For its types.
  interfacePath: ToolPath;
  // For its code.
  codegenInterfacePath: ToolPath;
};

// The crates of the library of the compiler that a crate sees without naming them.
const libraryCrateNames: Record<ProofCrate['kind'], LibraryCrateName[]> = {
  library: ['core', 'alloc', 'std'].map((name) => libraryCrateNameSchema.parse(name)),
  program: ['core', 'std'].map((name) => libraryCrateNameSchema.parse(name)),
};

const buildCrateInterface = (folderPath: ToolPath, crateName: CrateName | LibraryCrateName): CrateInterface =>
{
  return {
    interfacePath: joinToolPath(folderPath, buildArtifactFileName(crateName, 'rti')),
    codegenInterfacePath: joinToolPath(folderPath, buildArtifactFileName(crateName, 'rtc')),
  };
};

// Those of every crate this one sees: the compiler ships the ones of its library, and a check leaves the others.
export const listCrateInterfaces = (params: {
  toolchainFolderPath: ToolPath;
  targetFolderPath: ToolPath;
  crate: Pick<PackageCrate, 'kind' | 'dependencyNames'>;
}): CrateInterface[] =>
{
  const libraryFolderPath = joinToolPath(params.toolchainFolderPath, 'std');
  const checkedFolderPath = joinToolPath(params.targetFolderPath, 'check');

  return [
    ...libraryCrateNames[params.crate.kind].map((crateName) => buildCrateInterface(libraryFolderPath, crateName)),
    ...params.crate.dependencyNames.map((crateName) => buildCrateInterface(checkedFolderPath, crateName)),
  ];
};
