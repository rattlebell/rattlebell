import type { DetailedAnswer, ProofCrate, ProofInternalCrate } from '@rattlebell/proof-system/proof-system';

import { findInternalCrateOfPath } from '@rattlebell/proof-system/proof-project';
import { PROOFS_ROOT_PATH } from '@rattlebell/proof-system/proofs-root';

import { countUnprovedGoals, listUnprovedGoals } from './answer-text.ts';

const getInternalProofsRootPath = (internalCrate: ProofInternalCrate): string =>
{
  return `${internalCrate.folderPath}/${PROOFS_ROOT_PATH}`;
};

// The root of the proofs of the main crate of a package and of each internal one, relative to the package.
export const listProofsRootPaths = (rootCrate: ProofCrate): string[] =>
{
  return [PROOFS_ROOT_PATH, ...rootCrate.internalCrates.found.map(getInternalProofsRootPath)];
};

// Of those, the one of the crate of each open goal, in the order of the goals, so one can stand several times. A goal of
// a program below bins/ counts for the main crate.
export const listOpenProofsRootPaths = (rootCrate: ProofCrate, answer: DetailedAnswer): string[] =>
{
  const goals = listUnprovedGoals(answer);

  // A list that is cut does not say which crates its other goals are of, so each crate can have one.
  if (countUnprovedGoals(answer) > goals.length)
  {
    return listProofsRootPaths(rootCrate);
  }

  return goals.map((goal) =>
  {
    const internalCrate = findInternalCrateOfPath(rootCrate, goal.place.path);

    return internalCrate === null ? PROOFS_ROOT_PATH : getInternalProofsRootPath(internalCrate);
  });
};
