import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { Range } from '@rattlebell/contract/versions';

import { githubLoginToScope, parsePackageName } from '@rattlebell/contract/names';
import { isVersionResolvable } from '@rattlebell/contract/package-document';
import { anyVersionRange, buildCaretRange, findNewestSatisfyingVersion } from '@rattlebell/contract/versions';

import type { ForeignDependency, ForeignDependencySource } from './foreign/package.ts';

// Every dependency but one by path, which the disk decides.
export type RegistryDependency = ForeignDependency & {
  source: Exclude<ForeignDependencySource, { kind: 'path'; }>;
};

// Whether a package the registry finds by the name of the crate can help the user to decide.
export const isCandidateHelpful = {
  'no-owner-named': true,
  'no-package': true,
  'other-owner': true,
  'several-packages': true,
  'no-version-in-range': true,
  'range-not-read': true,
  'no-package-name': false,
  'same-folder': false,
  'registry-not-reached': false,
} as const satisfies Record<string, boolean>;

export type UndecidedReason = keyof typeof isCandidateHelpful;

type DependencyMatchMatched = {
  kind: 'matched';
  name: PackageName;
  range: Range;
};

type DependencyMatchUndecided = {
  kind: 'undecided';
  reason: UndecidedReason;
};

export type DependencyMatch = DependencyMatchMatched | DependencyMatchUndecided;

// The only names the match can accept; empty for a dependency no document decides.
export const listLookupNames = (dependency: RegistryDependency): PackageName[] =>
{
  if (dependency.source.kind !== 'github' || !parsePackageName(dependency.crateName).success)
  {
    return [];
  }

  const scope = githubLoginToScope(dependency.source.owner);
  const texts = scope === null ? [dependency.crateName] : [dependency.crateName, `${scope}__${dependency.crateName}`];

  return texts.flatMap((text) =>
  {
    const name = parsePackageName(text);

    return name.success ? [name.value] : [];
  });
};

// null where the registry answered, also that it holds no package of the name.
export const findLookupError = (answer: BellResult<PackageDocument>): BellError | null =>
{
  return answer.success || answer.error.code === 'not-found' ? null : answer.error;
};

const buildUndecided = (reason: UndecidedReason): DependencyMatch =>
{
  return { kind: 'undecided', reason: reason };
};

// A package is the dependency only where its verified owner is the one the other tool names: anybody may publish a
// package of the same name, and write any repository into it.
const matchOwnedDependency = (params: {
  dependency: RegistryDependency;
  owner: string;
  answers: BellResult<PackageDocument>[];
}): DependencyMatch =>
{
  if (params.answers.some((answer) => findLookupError(answer) !== null))
  {
    return buildUndecided('registry-not-reached');
  }

  const documents = params.answers.flatMap((answer) => answer.success ? [answer.value] : []);
  const scope = githubLoginToScope(params.owner);
  const [document, ...others] = documents.filter((candidate) => candidate.owner === scope);

  if (document === undefined)
  {
    return buildUndecided(documents.length === 0 ? 'no-package' : 'other-owner');
  }

  if (others.length > 0)
  {
    return buildUndecided('several-packages');
  }

  if (params.dependency.requirement !== null && params.dependency.range === null)
  {
    return buildUndecided('range-not-read');
  }

  const newestVersion = findNewestSatisfyingVersion(
    document.versions.filter(isVersionResolvable).map((entry) => entry.version),
    params.dependency.range ?? anyVersionRange,
  );

  if (newestVersion === null)
  {
    return buildUndecided('no-version-in-range');
  }

  return {
    kind: 'matched',
    name: document.name,
    range: params.dependency.range ?? buildCaretRange(newestVersion),
  };
};

// The answers are those for the names of listLookupNames.
export const matchDependency = (
  dependency: RegistryDependency,
  answers: BellResult<PackageDocument>[],
): DependencyMatch =>
{
  if (dependency.source.kind === 'same-folder')
  {
    return buildUndecided('same-folder');
  }

  if (!parsePackageName(dependency.crateName).success)
  {
    return buildUndecided('no-package-name');
  }

  switch (dependency.source.kind)
  {
    case 'github':
      return matchOwnedDependency({ dependency: dependency, owner: dependency.source.owner, answers: answers });
    case 'other':
    case 'unnamed':
      return buildUndecided('no-owner-named');
  }
};
