import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { Range, Version } from '@rattlebell/contract/versions';

import { githubLoginToScope, parsePackageName } from '@rattlebell/contract/names';
import { isVersionResolvable } from '@rattlebell/contract/package-document';
import { anyVersionRange, buildCaretRange, findNewestSatisfyingVersion } from '@rattlebell/contract/versions';

import type { ForeignDependency, ForeignDependencySource } from './foreign/package.ts';

import { buildProjectlessContext, listCandidateVersions } from '../resolve/version-refusals.ts';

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
  'no-version-ready': true,
  'range-not-read': true,
  'folder-not-named': true,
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

// The one an install takes now, never a prerelease; null where it takes none.
const findNewestCandidateVersion = (document: PackageDocument, now: Date): Version | null =>
{
  const candidates = listCandidateVersions({
    context: buildProjectlessContext({ now: now, young: { kind: 'wait' }, ageMetVersions: {} }),
    name: document.name,
    document: document,
  });

  return findNewestSatisfyingVersion(candidates.map((entry) => entry.version), anyVersionRange);
};

// A package is the dependency only where its verified owner is the one the other tool names: anybody may publish a
// package of the same name, and write any repository into it.
const matchOwnedDependency = (params: {
  dependency: RegistryDependency;
  owner: string;
  answers: BellResult<PackageDocument>[];
  now: Date;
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

  if (params.dependency.range !== null)
  {
    const versions = document.versions.filter(isVersionResolvable).map((entry) => entry.version);

    return findNewestSatisfyingVersion(versions, params.dependency.range) === null
      ? buildUndecided('no-version-in-range')
      : { kind: 'matched', name: document.name, range: params.dependency.range };
  }

  if (params.dependency.requirement !== null)
  {
    return buildUndecided('range-not-read');
  }

  const newestCandidate = findNewestCandidateVersion(document, params.now);

  return newestCandidate === null
    ? buildUndecided('no-version-ready')
    : { kind: 'matched', name: document.name, range: buildCaretRange(newestCandidate) };
};

export const matchDependency = (params: {
  dependency: RegistryDependency;
  // Those for the names of listLookupNames.
  answers: BellResult<PackageDocument>[];
  now: Date;
}): DependencyMatch =>
{
  const { source } = params.dependency;

  if (source.kind === 'same-folder')
  {
    return buildUndecided('same-folder');
  }

  if (!parsePackageName(params.dependency.crateName).success)
  {
    return buildUndecided('no-package-name');
  }

  switch (source.kind)
  {
    case 'github':
      return matchOwnedDependency({
        dependency: params.dependency,
        owner: source.owner,
        answers: params.answers,
        now: params.now,
      });
    case 'package-folder':
      return buildUndecided('folder-not-named');
    case 'other':
    case 'unnamed':
      return buildUndecided('no-owner-named');
  }
};
