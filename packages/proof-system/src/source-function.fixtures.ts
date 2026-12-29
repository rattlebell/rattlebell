import type { SourceFunction } from './proof-system.ts';

// Its proofName follows from its path.
export const buildSpecSourceFunction = (
  sourceFunction:
    & Pick<SourceFunction, 'path' | 'place' | 'body' | 'resultType'>
    & Partial<SourceFunction>,
): SourceFunction =>
{
  return {
    proofName: sourceFunction.path.split('::').slice(1).join('-'),
    isConst: false,
    hasContract: false,
    ...sourceFunction,
  };
};
