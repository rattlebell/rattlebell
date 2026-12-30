import type { PackageCrate } from '../proof-project.ts';
import type { ProofCrate } from '../proof-system.ts';
import type { ToolPath } from './tool-places.ts';

import { joinToolPath } from './tool-places.ts';

// What the compiler reads of a crate another one uses.
export type CrateInterface = {
  // For its types.
  interfacePath: ToolPath;
  // For its code.
  codegenInterfacePath: ToolPath;
};

// The crates of the library of the compiler that a crate sees without naming them.
const libraryCrateNames: Record<ProofCrate['kind'], string[]> = {
  library: ['core', 'alloc', 'std'],
  program: ['core', 'std'],
};

const buildCrateInterface = (folderPath: ToolPath, crateName: string): CrateInterface =>
{
  return {
    interfacePath: joinToolPath(folderPath, `${crateName}.rti`),
    codegenInterfacePath: joinToolPath(folderPath, `${crateName}.rtc`),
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
