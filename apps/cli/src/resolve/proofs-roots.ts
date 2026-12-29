import type { DetailedAnswer, ProofCrate, ProofInternalCrate } from '@rattlebell/proof-system/proof-system';

import { PROOFS_ROOT_PATH } from '@rattlebell/proof-system/proofs-root';

const getInternalProofsRootPath = (internalCrate: ProofInternalCrate): string =>
{
  return `${internalCrate.folderPath}/${PROOFS_ROOT_PATH}`;
};

// The root of the proofs of the main crate of a package and of each internal one, relative to the package.
export const listProofsRootPaths = (rootCrate: ProofCrate): string[] =>
{
  return [PROOFS_ROOT_PATH, ...rootCrate.internalCrates.found.map(getInternalProofsRootPath)];
};

// Of those, each one whose crate has an open goal the answer lists. A goal of a program below bins/ counts for the main
// crate.
export const listOpenProofsRootPaths = (rootCrate: ProofCrate, answer: DetailedAnswer): string[] =>
{
  if (answer.state !== 'refused' || answer.cause.kind !== 'goals-unproved')
  {
    return [];
  }

  const openPaths = answer.cause.goals.map((goal) =>
  {
    const internalCrate = rootCrate.internalCrates.found.find((crate) =>
    {
      return goal.place.path.startsWith(`${crate.folderPath}/`);
    });

    return internalCrate === undefined ? PROOFS_ROOT_PATH : getInternalProofsRootPath(internalCrate);
  });

  return listProofsRootPaths(rootCrate).filter((path) => openPaths.includes(path));
};
