import type { BellError } from '@rattlebell/contract/errors';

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
