import { describe, expect, it } from 'vitest';

import type { PackageName } from '@rattlebell/contract/names';

import { compilerStepOutcomeToError } from './compiler-step.ts';

const CRATE_NAME = 'rattle-core' as PackageName;

describe('compilerStepOutcomeToError', () =>
{
  it('returns null when the compiler exits with 0', () =>
  {
    expect(compilerStepOutcomeToError({ outcome: { kind: 'exited', exitCode: 0 }, crateName: CRATE_NAME })).toBeNull();
  });

  it('answers build-failed naming the crate and how the compiler ended', () =>
  {
    expect(compilerStepOutcomeToError({ outcome: { kind: 'exited', exitCode: 1 }, crateName: CRATE_NAME })).toEqual({
      code: 'build-failed',
      message: 'The rattle build of the crate rattle-core exited with the code 1.',
      fix:
        'Read the compiler output that bell build reported before this error, fix the cause in the source files it names, then run `bell build` again.',
    });
  });
});
