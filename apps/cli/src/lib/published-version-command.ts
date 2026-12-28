import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { CommandContext } from '../command.ts';

// The routes of published versions (unpublishVersion, yankVersion, unyankVersion, deprecateVersions,
// undeprecateVersions) accept a login of the browser or a token of kind cli, never one of kind ci.
const buildNotLoggedInError = (params: { registryUrl: string; commandLine: string; }): BellError =>
{
  return {
    code: 'not-logged-in',
    message: `No token is available for the registry ${params.registryUrl}.`,
    fix:
      `Run \`bell login --registry ${params.registryUrl}\`, or set RATTLEBELL_TOKEN to a token of kind cli, then run \`${params.commandLine}\` again.`,
  };
};

// The form of a command that acts on published versions through a route that needs a login: a fault of the input ends it
// before the login check, and a missing token before any request.
export const runPublishedVersionCommand = async <TRequest, TAnswer>(params: {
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
    const notLoggedInError = buildNotLoggedInError({
      registryUrl: params.context.registryUrl,
      commandLine: params.formatCommandLine(params.request.value),
    });

    return { success: false, error: notLoggedInError };
  }

  return params.callRegistry(params.request.value);
};
