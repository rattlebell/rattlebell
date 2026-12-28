import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { Range } from '@rattlebell/contract/versions';

import { githubLoginToScope, parsePackageName } from '@rattlebell/contract/names';
import { isVersionResolvable } from '@rattlebell/contract/package-document';
import { anyVersionRange, findNewestSatisfyingVersion, rangeSchema } from '@rattlebell/contract/versions';

import type { ForeignDependency } from './foreign-package.ts';

export type UndecidedReason =
  | 'no-owner-named'
  | 'no-package'
  | 'other-owner'
  | 'several-packages'
  | 'no-version-in-range'
  | 'range-not-read'
  | 'no-package-name'
  | 'same-folder'
  | 'registry-not-reached';

// Whether a package the registry finds by the name of the crate can help the user to decide.
export const isCandidateHelpful: Record<UndecidedReason, boolean> = {
  'no-owner-named': true,
  'no-package': true,
  'other-owner': true,
  'several-packages': true,
  'no-version-in-range': true,
  'range-not-read': true,
  'no-package-name': false,
  'same-folder': false,
  'registry-not-reached': false,
};

type DocumentLookupFound = {
  kind: 'found';
  document: PackageDocument;
};

type DocumentLookupAbsent = {
  kind: 'absent';
};

type DocumentLookupUnanswered = {
  kind: 'unanswered';
};

// What the registry said of one name.
export type DocumentLookup = DocumentLookupFound | DocumentLookupAbsent | DocumentLookupUnanswered;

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
export const listLookupNames = (dependency: ForeignDependency): PackageName[] =>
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

const buildUndecided = (reason: UndecidedReason): DependencyMatch =>
{
  return { kind: 'undecided', reason: reason };
};

// A package is the dependency only where its verified owner is the one the other tool names: anybody may publish a
// package of the same name, and write any repository into it.
const matchOwnedDependency = (params: {
  dependency: ForeignDependency;
  owner: string;
  lookups: DocumentLookup[];
}): DependencyMatch =>
{
  if (params.lookups.some((lookup) => lookup.kind === 'unanswered'))
  {
    return buildUndecided('registry-not-reached');
  }

  const documents = params.lookups.flatMap((lookup) => lookup.kind === 'found' ? [lookup.document] : []);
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

  // Without a range, the one bell add writes for a package named without one.
  const range = params.dependency.range ?? rangeSchema.parse(`^${newestVersion}`);

  return { kind: 'matched', name: document.name, range: range };
};

// null for a dependency by path, which the disk decides. The lookups are those of listLookupNames.
export const matchDependency = (dependency: ForeignDependency, lookups: DocumentLookup[]): DependencyMatch | null =>
{
  if (dependency.source.kind === 'path')
  {
    return null;
  }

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
      return matchOwnedDependency({ dependency: dependency, owner: dependency.source.owner, lookups: lookups });
    case 'other':
    case 'unnamed':
      return buildUndecided('no-owner-named');
  }
};
