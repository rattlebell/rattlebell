import type { FunctionContract } from './proof-system.ts';

export const buildSpecFunctionContract = (
  contract:
    & Pick<FunctionContract, 'crateName' | 'path' | 'proofName' | 'place' | 'body' | 'signature' | 'resultType'>
    & Partial<FunctionContract>,
): FunctionContract =>
{
  return {
    isConst: false,
    parameters: [],
    clauses: [],
    isComplete: true,
    isTotal: false,
    isPanicFree: false,
    isAssumed: false,
    isExported: true,
    ...contract,
  };
};
