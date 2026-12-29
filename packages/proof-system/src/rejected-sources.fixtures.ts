import type { SourcePlace } from '@rattlebell/contract/checks';

import type { RejectedSourceError, SourcesRejected } from './proof-system.ts';

import { internalCrateNameSchema, packageNameSchema } from '@rattlebell/contract/names';

// A field left out reads as null: the error is of the whole crate, or names no internal crate out of its reach.
export const buildSpecRejectedError = (params: {
  crateName: string;
  message: string;
  place?: SourcePlace | null;
  unknownInternalCrateName?: string | null;
}): RejectedSourceError =>
{
  const unknownInternalCrateName = params.unknownInternalCrateName ?? null;

  return {
    crateName: packageNameSchema.parse(params.crateName),
    message: params.message,
    place: params.place ?? null,
    unknownInternalCrateName: unknownInternalCrateName === null
      ? null
      : internalCrateNameSchema.parse(unknownInternalCrateName),
  };
};

// The answer of a run whose sources the compiler rejects.
export const buildSpecSourcesRejected = (
  ...errors: [RejectedSourceError, ...RejectedSourceError[]]
): { success: true; value: SourcesRejected; } =>
{
  return { success: true, value: { kind: 'sources-rejected', errors: errors } };
};
