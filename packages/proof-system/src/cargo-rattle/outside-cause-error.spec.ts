import { describe, expect, it } from 'vitest';

import { buildOutsideCauseError } from './outside-cause-error.ts';

describe('buildOutsideCauseError', () =>
{
  it('names the program and the cause under the code of the caller', () =>
  {
    expect(buildOutsideCauseError({
      code: 'build-failed',
      programText: 'cargo-rattle build',
      cause: 'it ended with exit code 2',
    })).toEqual({
      code: 'build-failed',
      message: 'cargo-rattle build failed for a cause outside the sources of the project: it ended with exit code 2',
      fix: 'Fix the cause it names on this machine or in the toolchain, then run the same command again.',
    });
  });
});
