import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Version } from '@rattlebell/contract/versions';
import type { ContractsOutcome, ProofRun } from '@rattlebell/proof-system/proof-system';

import type { SpecProofSystem } from './proof-system.ts';

import { compareVersions } from '@rattlebell/contract/versions';
import { getRootCrate } from '@rattlebell/proof-system/proof-project';

import { toSpecVersion } from './dependency-commands.ts';
import {
  buildSpecLoadedCrateFunctions,
  createSpecProofSystem,
  specAcceptedAnswer,
  specOpenGoal,
} from './proof-system.ts';

// Of each package of a proof, the project among them.
export type SpecVersions = Record<string, Version>;

export const specRefusedAnswer: CheckAnswer = {
  state: 'refused',
  cause: { kind: 'goals-unproved', goals: [specOpenGoal], goalCount: 1 },
};

export const specUndecidedAnswer: CheckAnswer = {
  state: 'undecided',
  cause: { kind: 'no-verdict', message: 'the prover stopped' },
};

const getSpecVersions = (run: ProofRun): SpecVersions =>
{
  return Object.fromEntries(run.project.crates.map((crate) => [crate.name, crate.version]));
};

export const isSpecVersionAtLeast = (version: Version | undefined, least: string): boolean =>
{
  return version !== undefined && compareVersions(version, toSpecVersion(least)) >= 0;
};

// Of a version that offers nothing.
export const specEmptyContracts: BellResult<ContractsOutcome> = {
  success: true,
  value: { kind: 'loaded', functions: [], types: [] },
};

// Every package is accepted but the project, whose answer follows from the versions below it. An error is one of the run.
export const createSpecVersionProver = (params: {
  answerProject: (versions: SpecVersions, run: ProofRun) => CheckAnswer | BellError | Promise<CheckAnswer | BellError>;
  // Left out, specEmptyContracts of each version.
  loadContracts?: (version: string) => BellResult<ContractsOutcome>;
}): SpecProofSystem =>
{
  return createSpecProofSystem({
    proveProject: async (run) =>
    {
      const answer = await params.answerProject(getSpecVersions(run), run);

      if ('code' in answer)
      {
        return { success: false, error: answer };
      }

      const root = getRootCrate(run.project);
      const crates = run.project.crates.map((crate) =>
      {
        return { name: crate.name, version: crate.version, answer: crate === root ? answer : specAcceptedAnswer };
      });

      return { success: true, value: { crates: crates } };
    },
    loadContracts: (run) =>
    {
      return Promise.resolve(params.loadContracts?.(getRootCrate(run.project).version) ?? specEmptyContracts);
    },
    // What bell add and bell update ask before they write the lockfile.
    loadCrateFunctions: () => Promise.resolve({ success: true, value: buildSpecLoadedCrateFunctions([]) }),
  });
};
