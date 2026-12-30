import type { DetailedAnswer, ProofCrate, ProofInternalCrate } from '@rattlebell/proof-system/proof-system';

import { findInternalCrateOfPath } from '@rattlebell/proof-system/proof-project';
import { PROOFS_ROOT_PATH } from '@rattlebell/proof-system/proofs-root';
import { PROGRAMS_FOLDER_NAME } from '@rattlebell/proof-system/source-folders';

import { countUnprovedGoals, listNamedGoals } from './answer-text.ts';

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
// a program below bins/ has none, since the default tactic of the main crate does not reach it.
export const listOpenProofsRootPaths = (params: {
  rootCrate: ProofCrate;
  answer: DetailedAnswer;
  // The compiler listed fewer errors than it found, and each one left out can be an open goal too.
  areErrorsTruncated: boolean;
}): string[] =>
{
  const goals = listNamedGoals(params.answer);
  const isCut = params.areErrorsTruncated || countUnprovedGoals(params.answer) > goals.length;

  // A list that is cut does not say which crates its other goals are of, so each crate can have one.
  if (isCut && countUnprovedGoals(params.answer) > 0)
  {
    return listProofsRootPaths(params.rootCrate);
  }

  const goalsOutsidePrograms = goals.filter((goal) => !goal.place.path.startsWith(`${PROGRAMS_FOLDER_NAME}/`));

  return goalsOutsidePrograms.map((goal) =>
  {
    const internalCrate = findInternalCrateOfPath(params.rootCrate, goal.place.path);

    return internalCrate === null ? PROOFS_ROOT_PATH : getInternalProofsRootPath(internalCrate);
  });
};
