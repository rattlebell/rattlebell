import type { SourcePlace } from '@rattlebell/contract/checks';

import type { SourceError, SourcesRejected } from './proof-system.ts';

import { packageNameSchema } from '@rattlebell/contract/names';

// Without a place, the error is of the whole crate.
export const buildSpecRejectedError = (params: {
  crateName: string;
  message: string;
  place?: SourcePlace | null;
}): SourceError =>
{
  return {
    crateName: packageNameSchema.parse(params.crateName),
    message: params.message,
    place: params.place ?? null,
  };
};

// The answer of a run whose sources the compiler rejects.
export const buildSpecSourcesRejected = (
  ...errors: [SourceError, ...SourceError[]]
): { success: true; value: SourcesRejected; } =>
{
  return { success: true, value: { kind: 'sources-rejected', errors: errors } };
};
