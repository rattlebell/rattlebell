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
    io: 'none',
    isAssumed: false,
    isForeignCode: false,
    isExported: true,
    ...contract,
  };
};
