import type { PackageCrate } from '../proof-project.ts';
import type { ProofCrate } from '../proof-system.ts';

// What the compiler reads of a crate another one uses.
export type CrateInterface = {
  // For its types.
  interfacePath: string;
  // For its code.
  codegenInterfacePath: string;
};

// The crates of the library of the compiler that a crate sees without naming them.
const libraryCrateNames: Record<ProofCrate['kind'], string[]> = {
  library: ['core', 'alloc', 'std'],
  program: ['core', 'std'],
};

const buildCrateInterface = (folderPath: string, crateName: string): CrateInterface =>
{
  return {
    interfacePath: `${folderPath}/${crateName}.rti`,
    codegenInterfacePath: `${folderPath}/${crateName}.rtc`,
  };
};

// Those of every crate this one sees: the compiler ships the ones of its library, and a check leaves the others.
export const listCrateInterfaces = (params: {
  toolchainFolderPath: string;
  targetFolderPath: string;
  crate: Pick<PackageCrate, 'kind' | 'dependencyNames'>;
}): CrateInterface[] =>
{
  const libraryFolderPath = `${params.toolchainFolderPath}/std`;
  const checkedFolderPath = `${params.targetFolderPath}/check`;

  return [
    ...libraryCrateNames[params.crate.kind].map((crateName) => buildCrateInterface(libraryFolderPath, crateName)),
    ...params.crate.dependencyNames.map((crateName) => buildCrateInterface(checkedFolderPath, crateName)),
  ];
};
