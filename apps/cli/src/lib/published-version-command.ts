import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { CommandContext } from '../command.ts';
import type { PackageVersionArgument } from './package-arguments.ts';

import { parsePackageVersionArgument } from './package-arguments.ts';

// The routes of a published version (unpublishVersion, yankVersion, unyankVersion) accept a login of the browser or a
// token of kind cli, never one of kind ci.
const buildNotLoggedInError = (params: { registryUrl: string; commandLine: string; }): BellError =>
{
  return {
    code: 'not-logged-in',
    message: `No token is available for the registry ${params.registryUrl}.`,
    fix:
      `Run \`bell login --registry ${params.registryUrl}\`, or set RATTLEBELL_TOKEN to a token of kind cli, then run \`${params.commandLine}\` again.`,
  };
};

// The form of a command that acts on one published version through a route that needs a login: it parses the
// argument, refuses a missing token, then calls the route.
export const runPublishedVersionCommand = async <TAnswer>(params: {
  positionals: string[];
  usage: string;
  formatCommandLine: (argument: PackageVersionArgument) => string;
  context: CommandContext;
  callRegistry: (argument: PackageVersionArgument) => Promise<BellResult<TAnswer>>;
}): Promise<BellResult<TAnswer>> =>
{
  const argument = parsePackageVersionArgument(params.positionals, params.usage);

  if (!argument.success)
  {
    return argument;
  }

  if (params.context.token === null)
  {
    const notLoggedInError = buildNotLoggedInError({
      registryUrl: params.context.registryUrl,
      commandLine: params.formatCommandLine(argument.value),
    });

    return { success: false, error: notLoggedInError };
  }

  return params.callRegistry(argument.value);
};
