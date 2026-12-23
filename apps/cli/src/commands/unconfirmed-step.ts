import type { BellError } from '@rattlebell/contract/errors';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';

// The end of a command that asks a person and got no confirmation, before it changed anything.
export const buildUnconfirmedStepError = (params: {
  // What nobody confirmed, such as "the change of the pin".
  step: string;
  cause: string;
  // How a person confirms it, as a sentence.
  confirmation: string;
}): BellError =>
{
  return {
    code: 'confirmation-required',
    message: `Nobody confirmed ${params.step}, because ${params.cause}. Nothing was changed.`,
    fix: `${params.confirmation} An AI agent stops here and leaves the answer to its user.`,
  };
};

// The end of a command whose project files changed after it showed what its step does, so a yes no longer covers it.
export const buildChangedProjectError = (params: {
  // What the command showed, such as "the packages the change of the pin leaves unproved".
  shown: string;
  // What changed meanwhile, as a clause.
  change: string;
  fix: string;
}): BellError =>
{
  return {
    code: 'confirmation-required',
    message:
      `The project changed while the command ran: ${params.change}. ${params.shown} may differ now, so the command wrote neither ${MANIFEST_FILE_NAME} nor ${LOCKFILE_FILE_NAME}.`,
    fix: params.fix,
  };
};
