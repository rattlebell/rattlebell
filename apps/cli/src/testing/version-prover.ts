import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Version } from '@rattlebell/contract/versions';
import type { ContractsOutcome, ProofRun } from '@rattlebell/proof-system/proof-system';

import type { SpecProofSystem } from './proof-system.ts';

import { buildNoVerdictAnswer } from '@rattlebell/contract/reported-text';
import { compareVersions } from '@rattlebell/contract/versions';
import { getRootCrate } from '@rattlebell/proof-system/proof-project';

import { toSpecVersion } from './dependency-commands.ts';
import { buildSpecLoadedCrateFunctions, createSpecProofSystem, specAcceptedAnswer } from './proof-system.ts';

// Of each package of a proof, the project among them.
export type SpecVersions = Record<string, Version>;

export const specUndecidedAnswer = buildNoVerdictAnswer('the prover stopped');

const getSpecVersions = (run: ProofRun): SpecVersions =>
{
  return Object.fromEntries(run.project.crates.map((crate) => [crate.name, crate.version]));
};

// Whether a proof holds a geometry that breaks it, which each version from 2.1.0 on does.
export const isGeometryBroken = (versions: SpecVersions): boolean =>
{
  const { geometry } = versions;

  return geometry !== undefined && compareVersions(geometry, toSpecVersion('2.1.0')) >= 0;
};

// Of a version that offers nothing.
export const specEmptyContracts: ContractsOutcome = { kind: 'loaded', functions: [], types: [] };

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
      const loaded = params.loadContracts?.(getRootCrate(run.project).version);

      return Promise.resolve(loaded ?? { success: true, value: specEmptyContracts });
    },
    // What bell add and bell update ask before they write the lockfile.
    loadCrateFunctions: () => Promise.resolve({ success: true, value: buildSpecLoadedCrateFunctions([]) }),
  });
};
