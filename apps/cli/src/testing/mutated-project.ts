import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { writeFolderFiles } from '@rattlebell/archive/folder-files';

import type { BellResult } from '@rattlebell/contract/errors';
import type {
  BuildOutcome,
  CrateAnswer,
  ProofFinding,
  ProofFindings,
  ProofRun,
  SourceFunction,
} from '@rattlebell/proof-system/proof-system';

import type { SpecCompilerProject, SpecProofSystem } from './proof-system.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { getRootCrate } from '@rattlebell/proof-system/proof-project';
import { buildSpecSourceFunction } from '@rattlebell/proof-system/source-function.fixtures';

import {
  buildSpecCrateAnswer,
  createSpecProofSystem,
  setUpSpecCompilerProject,
  specAcceptedAnswer,
  specOpenGoal,
} from './proof-system.ts';

export const SPEC_MUTATED_PATH = 'src/main.rt';

// Each body holds one operator, and bell has no value of the type Point, so each function with a contract has exactly
// one mutant.
export const SPEC_MUTATED_SOURCE = `fn add(x: u8, y: u8) -> Point { x + y }
fn scale(x: u8, y: u8) -> Point { x * y }
fn bare(x: u8, y: u8) -> Point { x + y }
`;

const buildSpecMutatedFunction = (name: string, fields: Pick<SourceFunction, 'hasContract'>): SourceFunction =>
{
  const functionStart = SPEC_MUTATED_SOURCE.indexOf(`fn ${name}(`);
  const place = {
    path: SPEC_MUTATED_PATH,
    line: SPEC_MUTATED_SOURCE.slice(0, functionStart).split('\n').length,
    column: 1,
  };

  return buildSpecSourceFunction({
    path: `app::${name}`,
    place: place,
    body: {
      startByte: SPEC_MUTATED_SOURCE.indexOf('{', functionStart),
      endByte: SPEC_MUTATED_SOURCE.indexOf('}', functionStart) + 1,
    },
    resultType: 'app::Point',
    hasContract: fields.hasContract,
  });
};

const specMutatedFunctions = [
  buildSpecMutatedFunction('add', { hasContract: true }),
  buildSpecMutatedFunction('scale', { hasContract: true }),
  buildSpecMutatedFunction('bare', { hasContract: false }),
];

export const loadSpecMutatedText = (run: Pick<ProofRun, 'project'>): Promise<string> =>
{
  return readFile(join(getRootCrate(run.project).folderPath, SPEC_MUTATED_PATH), 'utf8');
};

export const specLibraryBuilt: BellResult<BuildOutcome> = {
  success: true,
  value: { kind: 'built', programs: [], functionCounts: null },
};

type SpecProofAnswer = BellResult<{ crates: CrateAnswer[]; findings: ProofFindings; }>;

export const buildSpecProofAnswer = (
  app: CrateAnswer['answer'],
  findings: ProofFindings = { entries: [], isComplete: true },
): SpecProofAnswer =>
{
  const crates = [buildSpecCrateAnswer('geometry', specAcceptedAnswer), buildSpecCrateAnswer('app', app)];

  return { success: true, value: { crates: crates, findings: findings } };
};

// Refuses a changed add, and accepts every other change.
export const proveSpecMutatedProject = async (run: ProofRun): Promise<SpecProofAnswer> =>
{
  const text = await loadSpecMutatedText(run);

  if (!text.includes('fn add(x: u8, y: u8) -> Point { x - y }'))
  {
    return buildSpecProofAnswer(specAcceptedAnswer);
  }

  const goal = { ...specOpenGoal, functionName: 'add', place: { path: SPEC_MUTATED_PATH, line: 1, column: 33 } };
  const finding: ProofFinding = {
    crateName: packageNameSchema.parse('app'),
    message: goal.message,
    place: goal.place,
    proofName: goal.functionName,
    isRefusal: true,
  };

  return buildSpecProofAnswer(
    { state: 'refused', cause: { kind: 'goals-unproved', goals: [goal], goalCount: 1 } },
    { entries: [finding], isComplete: true },
  );
};

// A prover of the project above, but for the answers of the spec.
export const createSpecMutationProver = (
  answers: Parameters<typeof createSpecProofSystem>[0] = {},
): SpecProofSystem =>
{
  return createSpecProofSystem({
    loadFunctions: () =>
    {
      return Promise.resolve({ success: true, value: { kind: 'loaded', functions: specMutatedFunctions } });
    },
    buildProject: () => Promise.resolve(specLibraryBuilt),
    proveProject: proveSpecMutatedProject,
    ...answers,
  });
};

export const setUpSpecMutatedProject = async (
  proofSystem: SpecProofSystem,
  files: Record<string, string> = {},
): Promise<SpecCompilerProject> =>
{
  const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

  await writeFolderFiles(project.projectFolderPath, { [SPEC_MUTATED_PATH]: SPEC_MUTATED_SOURCE, ...files });

  return project;
};
