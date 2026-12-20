import type { BellError } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { ChildProcessOutcome } from '../lib/child-process.ts';

import { formatChildProcessOutcome } from '../lib/child-process.ts';

export const compilerStepOutcomeToError = (params: {
  outcome: ChildProcessOutcome;
  crateName: PackageName;
}): BellError | null =>
{
  if (params.outcome.kind === 'exited' && params.outcome.exitCode === 0)
  {
    return null;
  }

  return {
    code: 'build-failed',
    message: `The rattle build of the crate ${params.crateName} ${formatChildProcessOutcome(params.outcome)}.`,
    fix:
      'Read the compiler output that bell build reported before this error, fix the cause in the source files it names, then run `bell build` again.',
  };
};
