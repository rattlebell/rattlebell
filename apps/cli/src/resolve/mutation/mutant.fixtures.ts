import type { SourceFunction } from '@rattlebell/proof-system/proof-system';

import { packageNameSchema } from '@rattlebell/contract/names';
import { buildSpecSourceFunction } from '@rattlebell/proof-system/source-function.fixtures';

import type { Mutant } from './mutant.ts';

export const specRootName = packageNameSchema.parse('geometry');

const specPlace = { path: 'src/lib.rt', line: 1, column: 1 };

// It has a contract.
export const buildSpecFunction = (path: string, fields: Partial<SourceFunction> = {}): SourceFunction =>
{
  return buildSpecSourceFunction({
    path: path,
    place: specPlace,
    body: null,
    resultType: 'u8',
    hasContract: true,
    ...fields,
  });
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
