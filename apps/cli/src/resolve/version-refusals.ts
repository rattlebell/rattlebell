import type {
  IndexDocument,
  IndexVersion,
  UnacceptedVersionPlatformState,
  VersionPlatformState,
} from '@rattlebell/contract/index-document';
import type { LockedPackage, Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { DependencyCombination } from '@rattlebell/contract/platform-checks';
import type { Version } from '@rattlebell/contract/versions';
import type { MissingCombination } from '@rattlebell/resolver/search';

import {
  getVersionPlatformState,
  isVersionResolvable,
  listAcceptedCombinations,
} from '@rattlebell/contract/index-document';
import { isUnsafeDependency } from '@rattlebell/contract/manifest';
import { formatPackageVersionDisplayName, getPackageScope, listPackageEntries } from '@rattlebell/contract/names';

type VersionRefusalYanked = {
  kind: 'yanked';
};

type VersionRefusalTooYoung = {
  kind: 'too-young';
  // An ISO time.
  comesOfAgeAt: string;
};

export type VersionRefusalNotAccepted = {
  kind: 'not-accepted';
  state: UnacceptedVersionPlatformState;
};

// The index document of the package holds no entry for the version.
export type VersionRefusalNotListed = {
  kind: 'not-listed';
};

export type VersionRefusalUnpublished = {
  kind: 'unpublished';
};

// The platform accepted the version, which declares dependencies, and no accepted check lists with which ones.
type VersionRefusalCombinationsUnlisted = {
  kind: 'combinations-unlisted';
};

// Why the platform lets a version into no graph.
export type AcceptanceRefusal = VersionRefusalNotAccepted | VersionRefusalCombinationsUnlisted;

// Why a published version that satisfies the ranges is no candidate.
export type CandidateRefusal = AcceptanceRefusal | VersionRefusalYanked | VersionRefusalTooYoung;

// What holds back a version whose platform state is accepted. The holder of a missing combination can be the version
// itself or another package of the graph.
export type CombinationRefusal = VersionRefusalCombinationsUnlisted | MissingCombination;

// Every reason that holds a version back, of a resolution or of a lockfile.
type VersionRefusal =
  | CandidateRefusal
  | MissingCombination
  | VersionRefusalNotListed
  | VersionRefusalUnpublished;

export type RefusedVersion<TRefusal extends VersionRefusal> = {
  version: Version;
  reason: TRefusal;
};

export type LockedRegistryPackage = Extract<LockedPackage, { source: 'registry'; }>;

// What decides whether a version is a candidate, beside its index document.
export type CandidateContext = {
  root: Manifest;
  now: Date;
  locked: Lockfile | null;
};

const MILLISECONDS_PER_HOUR = 3_600_000;

// How much of a missing combination a text names, so it stays readable whatever the registry lists.
const COMBINATION_MAX_COUNT = 5;
const COMBINED_DEPENDENCY_MAX_COUNT = 3;

const unacceptedPlatformStateTexts: Record<UnacceptedVersionPlatformState, string> = {
  'pending': 'pending at the platform',
  'refused': 'refused at the platform',
  'undecided': 'undecided at the platform',
  'not-checked': 'not checked by its registry',
};

// The entries of minimumReleaseAgeExclude that each admit the package.
export const listReleaseAgeExclusions = (name: PackageName): string[] =>
{
  const scope = getPackageScope(name);

  return scope === null ? [name] : [name, `${scope}__*`];
};

// null when the minimum release age of the root admits the version already.
export const findReleaseAgeComingOfAge = (params: {
  root: Manifest;
  now: Date;
  name: PackageName;
  publishedAt: string;
}): Date | null =>
{
  const exclusions = listReleaseAgeExclusions(params.name);
  const excluded = params.root.minimumReleaseAgeExclude.some((exclusion) => exclusions.includes(exclusion));

  if (params.root.minimumReleaseAgeHours === 0 || excluded)
  {
    return null;
  }

  const comesOfAgeAtMs = Date.parse(params.publishedAt) + params.root.minimumReleaseAgeHours * MILLISECONDS_PER_HOUR;

  return comesOfAgeAtMs <= params.now.getTime() ? null : new Date(comesOfAgeAtMs);
};

// The one rule of the platform for the state of a version: null only when the platform accepted it.
export const toPlatformRefusal = (state: VersionPlatformState): VersionRefusalNotAccepted | null =>
{
  if (state === 'accepted')
  {
    return null;
  }

  return { kind: 'not-accepted', state: state };
};

export const findPlatformRefusal = (
  document: IndexDocument,
  version: IndexVersion,
): VersionRefusalNotAccepted | null =>
{
  return toPlatformRefusal(getVersionPlatformState(document, version));
};

// Why the platform lets the version into no graph at all, whatever the graph holds.
export const findAcceptanceRefusal = (document: IndexDocument, version: IndexVersion): AcceptanceRefusal | null =>
{
  const platformRefusal = findPlatformRefusal(document, version);

  if (platformRefusal !== null)
  {
    return platformRefusal;
  }

  return listAcceptedCombinations(version).length === 0 ? { kind: 'combinations-unlisted' } : null;
};

// null also for a refused version of a name the root waives.
export const findBindingAcceptanceRefusal = (params: {
  root: Manifest;
  name: PackageName;
  document: IndexDocument;
  version: IndexVersion;
}): AcceptanceRefusal | null =>
{
  return isUnsafeDependency(params.root, params.name) ? null : findAcceptanceRefusal(params.document, params.version);
};

export const isCombinationRefusal = (refusal: VersionRefusal): refusal is CombinationRefusal =>
{
  return refusal.kind === 'combinations-unlisted' || refusal.kind === 'combination-missing';
};

// An unpublished version keeps its entry and its checks, so its platform state says nothing against it.
export const findUnavailableVersionRefusal = (
  indexed: IndexVersion | null,
): VersionRefusalNotListed | VersionRefusalUnpublished | null =>
{
  if (indexed === null)
  {
    return { kind: 'not-listed' };
  }

  return indexed.state === 'unpublished' ? { kind: 'unpublished' } : null;
};

export const formatLimitedList = (params: {
  texts: string[];
  limit: number;
  separator: string;
}): string =>
{
  const listText = params.texts.slice(0, params.limit).join(params.separator);
  const restCount = params.texts.length - params.limit;

  return restCount > 0 ? `${listText}, and ${restCount} more` : listText;
};

const formatCombination = (combination: DependencyCombination): string =>
{
  return formatLimitedList({
    texts: listPackageEntries(combination).map(([name, version]) => formatPackageVersionDisplayName(name, version)),
    limit: COMBINED_DEPENDENCY_MAX_COUNT,
    separator: ' and ',
  });
};

// What "the platform" did, so a sentence and a clause each start it their own way. The alternatives stay apart: a list
// per dependency would name pairs nobody accepted.
export const formatMissingCombination = (missing: MissingCombination): string =>
{
  const alternativesText = formatLimitedList({
    texts: missing.acceptedWith.map(formatCombination),
    limit: COMBINATION_MAX_COUNT,
    separator: ', or ',
  });

  return `accepted ${
    formatPackageVersionDisplayName(missing.holder.name, missing.holder.version)
  } only with ${alternativesText}`;
};

export const formatVersionRefusal = (refusal: VersionRefusal): string =>
{
  switch (refusal.kind)
  {
    case 'yanked':
      return 'yanked';
    case 'too-young':
      return `younger than the minimum release age until ${refusal.comesOfAgeAt}`;
    case 'not-accepted':
      return unacceptedPlatformStateTexts[refusal.state];
    case 'not-listed':
      return 'not listed by its registry';
    case 'unpublished':
      return 'unpublished';
    case 'combinations-unlisted':
      return 'accepted at the platform, but its registry does not list with which dependencies';
    case 'combination-missing':
      return `the platform ${formatMissingCombination(refusal)}`;
  }
};

export const formatRefusedVersion = (refused: RefusedVersion<VersionRefusal>): string =>
{
  return `${refused.version} (${formatVersionRefusal(refused.reason)})`;
};

export const formatRefusedVersions = (versions: RefusedVersion<VersionRefusal>[]): string =>
{
  return versions.map(formatRefusedVersion).join(', ');
};

export const findLockedRegistryPackage = (
  locked: Lockfile | null,
  name: PackageName,
): LockedRegistryPackage | null =>
{
  if (locked === null)
  {
    return null;
  }

  const entry = locked.packages[name];

  if (entry === undefined || entry.source !== 'registry')
  {
    return null;
  }

  return entry;
};

export const listPublishedVersions = (document: IndexDocument): IndexVersion[] =>
{
  return document.versions.filter((version) => version.state === 'published');
};

// The lock lifts only the yank of its own version. A waived version the platform has not accepted stays a candidate,
// where its platform tier orders it.
export const findCandidateRefusal = (params: {
  context: CandidateContext;
  name: PackageName;
  document: IndexDocument;
  version: IndexVersion;
}): CandidateRefusal | null =>
{
  const lockedVersion = findLockedRegistryPackage(params.context.locked, params.name)?.version;
  const judged = params.version.version === lockedVersion ? { ...params.version, yank: null } : params.version;

  if (!isVersionResolvable(judged))
  {
    return { kind: 'yanked' };
  }

  const acceptanceRefusal = findBindingAcceptanceRefusal({
    root: params.context.root,
    name: params.name,
    document: params.document,
    version: params.version,
  });

  if (acceptanceRefusal !== null)
  {
    return acceptanceRefusal;
  }

  const comesOfAge = findReleaseAgeComingOfAge({
    root: params.context.root,
    now: params.context.now,
    name: params.name,
    publishedAt: params.version.publishedAt,
  });

  if (comesOfAge !== null)
  {
    return { kind: 'too-young', comesOfAgeAt: comesOfAge.toISOString() };
  }

  return null;
};

export const listCandidateVersions = (params: {
  context: CandidateContext;
  name: PackageName;
  document: IndexDocument;
}): IndexVersion[] =>
{
  return listPublishedVersions(params.document).filter((version) =>
  {
    return findCandidateRefusal({
      context: params.context,
      name: params.name,
      document: params.document,
      version: version,
    }) === null;
  });
};
