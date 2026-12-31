import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { CommandContext } from '../command.ts';

import { formatLoginCall } from './registry.ts';

// Every route that runLoggedInCommand calls accepts a login of the browser or a token of kind cli, never one of kind ci.
const buildNotLoggedInError = (
  context: Pick<CommandContext, 'registryUrl' | 'env'>,
  commandLine: string,
): BellError =>
{
  const loginCall = formatLoginCall(context);

  return {
    code: 'not-logged-in',
    message: `No token is available for the registry ${context.registryUrl}.`,
    fix: `Run \`${loginCall}\`, or set RATTLEBELL_TOKEN to a token of kind cli, then run \`${commandLine}\` again.`,
  };
};

// The form of a command whose route needs the login of a person: a fault of the input ends it before the login check, and
// a missing token before any request.
export const runLoggedInCommand = async <TRequest, TAnswer>(params: {
  // Of the route, parsed from what the person typed.
  request: BellResult<TRequest>;
  formatCommandLine: (request: TRequest) => string;
  context: CommandContext;
  callRegistry: (request: TRequest) => Promise<BellResult<TAnswer>>;
}): Promise<BellResult<TAnswer>> =>
{
  if (!params.request.success)
  {
    return params.request;
  }

  if (params.context.token === null)
  {
    const commandLine = params.formatCommandLine(params.request.value);

    return { success: false, error: buildNotLoggedInError(params.context, commandLine) };
  }

  return params.callRegistry(params.request.value);
};
