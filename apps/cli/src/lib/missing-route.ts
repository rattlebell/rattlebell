import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { CommandContext } from '../command.ts';

export type MissingRoute = {
  context: CommandContext;
  // Ends the sentence that starts with the registry, such as `serves no advisories yet`.
  lack: string;
  fix: string;
};

export const REGISTRY_UPDATE_FIX = 'Try again after an update of the registry.';

// What the owner of a package can do while the registry lacks a way to say what is wrong with a version. The package
// stands as a person types it.
export const formatOtherNoticeFix = (packageText: string): string =>
{
  return `Say it in the README of the next version you publish, or yank a broken version with \`bell yank ${packageText}@<version> --message <message>\`. ${REGISTRY_UPDATE_FIX}`;
};

const buildMissingRouteError = (route: MissingRoute): BellError =>
{
  return {
    code: 'not-implemented',
    message: `The registry ${route.context.registryUrl} ${route.lack}.`,
    fix: route.fix,
  };
};

const isNotFoundAnswer = (answer: BellResult<unknown>): boolean =>
{
  return !answer.success && answer.error.code === 'not-found';
};

// For a route where not-found can only mean that the registry lacks it. Every other answer passes through.
export const explainRouteNotFound = <TAnswer>(
  answer: BellResult<TAnswer>,
  route: MissingRoute,
): BellResult<TAnswer> =>
{
  return isNotFoundAnswer(answer) ? { success: false, error: buildMissingRouteError(route) } : answer;
};

// For a route by the name of a package: a registry without the route answers it with the code of an unknown package, so
// the document of the package tells the two apart.
export const explainPackageRouteNotFound = async <TAnswer>(
  answer: BellResult<TAnswer>,
  route: MissingRoute & { name: PackageName; },
): Promise<BellResult<TAnswer>> =>
{
  if (!isNotFoundAnswer(answer))
  {
    return answer;
  }

  const document = await route.context.registry.packages.getPackageDocument({ name: route.name });

  return document.success ? { success: false, error: buildMissingRouteError(route) } : document;
};
