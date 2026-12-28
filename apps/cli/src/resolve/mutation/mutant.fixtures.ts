import type { FunctionContract } from '@rattlebell/proof-system/proof-system';

import { packageNameSchema } from '@rattlebell/contract/names';

import type { Mutant } from './mutant.ts';

export const specRootName = packageNameSchema.parse('geometry');

const specPlace = { path: 'src/lib.rt', line: 1, column: 1 };

// It ensures something, and its proofName follows from its path.
export const buildSpecFunction = (path: string, fields: Partial<FunctionContract> = {}): FunctionContract =>
{
  return {
    crateName: specRootName,
    path: path,
    proofName: path.split('::').slice(1).join('-'),
    place: specPlace,
    body: null,
    isConst: false,
    signature: '',
    parameters: [],
    resultType: { written: 'u8', resolved: 'u8' },
    clauses: [{ keyword: 'ensures', name: null, text: '', isAboutRawMemory: false, place: specPlace }],
    isComplete: true,
    isTotal: true,
    isPanicFree: true,
    isAssumed: false,
    isExported: true,
    ...fields,
  };
};

// A change of the function with the proofName, at its place among those of the file.
export const buildSpecMutant = (
  proofName: string,
  startByte: number,
  fields: Partial<Mutant & Mutant['mutatedFunction']> = {},
): Mutant =>
{
  const { isConst = false, hasSizeProof = false, ...others } = fields;

  return {
    mutatedFunction: {
      path: `geometry::${proofName}`,
      proofName: proofName,
      isConst: isConst,
      hasSizeProof: hasSizeProof,
    },
    kind: 'constant',
    place: specPlace,
    range: { startByte: startByte, endByte: startByte + 1 },
    original: '1',
    replacement: '2',
    ...others,
  };
};
