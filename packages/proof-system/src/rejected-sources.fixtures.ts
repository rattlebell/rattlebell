import type { SourcePlace } from '@rattlebell/contract/checks';

import type { SourceError, SourcesRejected } from './proof-system.ts';

import { packageNameSchema } from '@rattlebell/contract/names';

export type SpecRejectedError = {
  crateName: string;
  message: string;
  // Without one, the error is of the whole crate.
  place?: SourcePlace | null;
};

const toSourceError = (error: SpecRejectedError): SourceError =>
{
  return {
    crateName: packageNameSchema.parse(error.crateName),
    message: error.message,
    place: error.place ?? null,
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
    value: { kind: 'sources-rejected', errors: [toSourceError(firstError), ...otherErrors.map(toSourceError)] },
  };
};
