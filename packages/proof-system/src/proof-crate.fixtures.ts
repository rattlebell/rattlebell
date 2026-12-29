import type { InternalCrateName } from '@rattlebell/contract/names';

import type { ProofCrate, ProofInternalCrate, ProofProgram } from './proof-system.ts';

import {
  internalCrateNameSchema,
  packageNameSchema,
  programNameSchema,
  splitInternalCrateName,
} from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

const toInternalCrateNames = (names: string[]): InternalCrateName[] =>
{
  return names.map((name) => internalCrateNameSchema.parse(name));
};

type SpecCrateFields = Partial<Omit<ProofCrate, 'name' | 'dependencyNames' | 'usedCrateNames'>> & {
  dependencyNames?: string[];
  usedCrateNames?: string[];
};

export const buildSpecCrate = (name: string, fields: SpecCrateFields = {}): ProofCrate =>
{
  return {
    version: versionSchema.parse('1.0.0'),
    kind: 'library',
    folderPath: `/packages/${name}`,
    rootFilePath: 'src/lib.rt',
    internalCrates: { found: [], faults: [] },
    unprovedModules: [],
    axioms: [],
    ...fields,
    name: packageNameSchema.parse(name),
    dependencyNames: (fields.dependencyNames ?? []).map((dependencyName) => packageNameSchema.parse(dependencyName)),
    usedCrateNames: toInternalCrateNames(fields.usedCrateNames ?? []),
  };
};

export const buildSpecInternalCrate = (name: string, usedCrateNames: string[] = []): ProofInternalCrate =>
{
  const crateName = internalCrateNameSchema.parse(name);

  return {
    name: crateName,
    folderPath: `crates/${splitInternalCrateName(crateName).folderName}`,
    rootFilePath: 'src/lib.rt',
    usedCrateNames: toInternalCrateNames(usedCrateNames),
  };
};

export const buildSpecProgram = (name: string, usedCrateNames: string[] = []): ProofProgram =>
{
  return {
    name: programNameSchema.parse(name),
    folderPath: `bins/${name}`,
    rootFilePath: 'src/main.rt',
    usedCrateNames: toInternalCrateNames(usedCrateNames),
  };
};
