import type { SourcePlace } from '@rattlebell/contract/checks';

import type { RejectedSourceError, SourcesRejected } from './proof-system.ts';

import { internalCrateNameSchema, packageNameSchema } from '@rattlebell/contract/names';

export type SpecRejectedError = {
  crateName: string;
  message: string;
  // Without one, the error is of the whole crate.
  place?: SourcePlace | null;
  // Without one, the error names no internal crate out of its reach.
  unknownInternalCrateName?: string;
};

const toRejectedError = (error: SpecRejectedError): RejectedSourceError =>
{
  return {
    crateName: packageNameSchema.parse(error.crateName),
    message: error.message,
    place: error.place ?? null,
    unknownInternalCrateName: error.unknownInternalCrateName === undefined
      ? null
      : internalCrateNameSchema.parse(error.unknownInternalCrateName),
  };
};

// The answer of a run whose sources the compiler rejects.
export const buildSpecSourcesRejected = (
  ...errors: [SpecRejectedError, ...SpecRejectedError[]]
): { success: true; value: SourcesRejected; } =>
{
  const [firstError, ...otherErrors] = errors;

  return {
    success: true,
    value: { kind: 'sources-rejected', errors: [toRejectedError(firstError), ...otherErrors.map(toRejectedError)] },
  };
};
