import type { FunctionContract } from './proof-system.ts';

export const buildSpecFunctionContract = (
  contract:
    & Pick<FunctionContract, 'crateName' | 'path' | 'proofName' | 'place' | 'body' | 'signature' | 'resultType'>
    & Partial<FunctionContract>,
): FunctionContract =>
{
  return {
    isConst: false,
    clauses: [],
    isComplete: true,
    isAssumed: false,
    isExported: true,
    ...contract,
  };
};
