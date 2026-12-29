import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandContext } from '../command.ts';
import type { PackageRangeArgument } from './package-arguments.ts';
import type { ReachedVersions } from './reached-versions.ts';

import { explainPackageRouteNotFound } from './missing-route.ts';
import { buildNoVersionReachedError } from './reached-versions.ts';

// What bell deprecate and bell undeprecate do behind the login check.
export const callDeprecationRoute = async <TRequest extends PackageRangeArgument, TAnswer extends ReachedVersions>(
  params: {
    context: CommandContext;
    request: TRequest;
    callRoute: (request: TRequest) => Promise<BellResult<TAnswer>>;
    // What to do at a registry that lacks the route.
    unsupportedFix: string;
  },
): Promise<BellResult<TAnswer>> =>
{
  const answer = await explainPackageRouteNotFound(await params.callRoute(params.request), {
    context: params.context,
    name: params.request.name,
    lack: 'takes no deprecations yet, so nothing changed',
    fix: params.unsupportedFix,
  });

  if (!answer.success || answer.value.versions.length > 0)
  {
    return answer;
  }

  const error = buildNoVersionReachedError({
    name: params.request.name,
    rangeText: params.request.range,
    versionText: 'published version',
  });

  return { success: false, error: error };
};
