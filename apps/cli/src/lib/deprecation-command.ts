import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import type { CommandContext } from '../command.ts';
import type { PackageRangeArgument } from './package-arguments.ts';

import { formatCount } from './format-count.ts';

type ReachedVersions = {
  name: PackageName;
  versions: Version[];
};

const buildNoVersionReachedError = (request: PackageRangeArgument): BellError =>
{
  const nameText = formatPackageDisplayName(request.name);
  const infoText = `\`bell info ${nameText}\` lists its versions`;

  if (request.range === null)
  {
    return {
      code: 'version-unsatisfied',
      message: `The package ${nameText} has no published version, so nothing changed.`,
      fix: `${infoText}.`,
    };
  }

  return {
    code: 'version-unsatisfied',
    message: `The package ${nameText} has no published version in the range ${request.range}, so nothing changed.`,
    fix: `${infoText}. Run the command again with a range that holds a published one.`,
  };
};

// A registry without the route answers it with the code of an unknown package, so the document of the package tells the
// two apart.
const explainNotFound = async (params: {
  context: CommandContext;
  name: PackageName;
  unsupportedFix: string;
}): Promise<BellError> =>
{
  const document = await params.context.registry.packages.getPackageDocument({ name: params.name });

  if (!document.success)
  {
    return document.error;
  }

  return {
    code: 'not-implemented',
    message: `The registry ${params.context.registryUrl} takes no deprecations yet, so nothing changed.`,
    fix: params.unsupportedFix,
  };
};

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
  const answer = await params.callRoute(params.request);

  if (!answer.success)
  {
    if (answer.error.code !== 'not-found')
    {
      return answer;
    }

    const error = await explainNotFound({
      context: params.context,
      name: params.request.name,
      unsupportedFix: params.unsupportedFix,
    });

    return { success: false, error: error };
  }

  if (answer.value.versions.length === 0)
  {
    return { success: false, error: buildNoVersionReachedError(params.request) };
  }

  return answer;
};

// A single version by its number, several by their count.
export const formatReachedVersions = (reached: ReachedVersions): string =>
{
  const [first, ...rest] = reached.versions;

  if (first !== undefined && rest.length === 0)
  {
    return formatPackageVersionDisplayName(reached.name, first);
  }

  const countText = formatCount(reached.versions.length, 'version', 'versions');

  return `${countText} of ${formatPackageDisplayName(reached.name)}`;
};
