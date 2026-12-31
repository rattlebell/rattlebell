import type { ContractChange, ContractChangeOf, FunctionChangeDetail } from './contract-change.ts';

type FunctionChange = ContractChangeOf<'function', FunctionChangeDetail>;

export const buildSpecFunctionChange = (
  detail: FunctionChangeDetail,
  fields: Partial<Omit<FunctionChange, 'subject' | 'detail'>> = {},
): ContractChange =>
{
  return {
    subject: 'function',
    path: 'geometry::area',
    tier: 'unknown',
    beforePlace: { path: 'src/lib.rt', line: 1, column: 1 },
    afterPlace: { path: 'src/lib.rt', line: 1, column: 1 },
    canStemFromCompilers: false,
    ...fields,
    detail: detail,
  };
};
