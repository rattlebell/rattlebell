import { describe, expect, it } from 'vitest';

import type { RejectedSourceError } from '@rattlebell/proof-system/proof-system';

import { internalCrateNameSchema, packageNameSchema } from '@rattlebell/contract/names';
import { buildSpecCrate, buildSpecInternalCrate } from '@rattlebell/proof-system/proof-crate.fixtures';

import { explainUnknownInternalCrates } from './unknown-internal-crates.ts';

const project = {
  crates: [
    buildSpecCrate('acme__http', {
      internalCrates: { found: [buildSpecInternalCrate('acme__http___codec')], faults: [] },
    }),
    buildSpecCrate('app', { dependencyNames: ['acme__http'] }),
  ],
};

const buildError = (crateName: string, unknownName: string | null): RejectedSourceError =>
{
  return {
    crateName: packageNameSchema.parse(crateName),
    message: 'an error',
    place: null,
    unknownInternalCrateName: unknownName === null ? null : internalCrateNameSchema.parse(unknownName),
  };
};

const INTERNAL_ELSEWHERE_TEXT =
  'The crate acme__http___codec is internal to @acme/http: only that package can use it, and any other one uses what the main crate acme__http offers.';
const FOLDER_MISSING_TEXT =
  '@acme/http has no internal crate acme__http___wire: it would be the folder crates/wire with src/lib.rt and without a rattlebell.json of its own.';

describe('explainUnknownInternalCrates', () =>
{
  it.each([
    {
      title: 'the package a crate is internal to',
      error: buildError('app', 'acme__http___codec'),
      explanation: INTERNAL_ELSEWHERE_TEXT,
    },
    {
      title: 'that package also where it has no such crate',
      error: buildError('app', 'acme__http___wire'),
      explanation: INTERNAL_ELSEWHERE_TEXT.replace('acme__http___codec', 'acme__http___wire'),
    },
    {
      title: 'the folder the package lacks',
      error: buildError('acme__http', 'acme__http___wire'),
      explanation: FOLDER_MISSING_TEXT,
    },
    {
      title: 'that a crate has to name the one its package has',
      error: buildError('acme__http', 'acme__http___codec'),
      explanation:
        '@acme/http has the internal crate acme__http___codec, and only a crate whose sources name it can use it: that crate has to name it once, such as in a `use`, also where a macro expands to it.',
    },
  ])('names $title', ({ error, explanation }) =>
  {
    expect(explainUnknownInternalCrates([error], project)).toEqual([explanation]);
  });

  it('gives each reason once, and none for an error that misses no internal crate', () =>
  {
    const errors = [
      buildError('acme__http', 'acme__http___wire'),
      buildError('app', null),
      buildError('app', 'acme__http___codec'),
      buildError('acme__http', 'acme__http___wire'),
    ];

    expect(explainUnknownInternalCrates(errors, project)).toEqual([FOLDER_MISSING_TEXT, INTERNAL_ELSEWHERE_TEXT]);
  });
});
