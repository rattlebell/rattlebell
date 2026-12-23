import type {
  IndexDocument,
  IndexVersion,
  UnacceptedVersionPlatformState,
  VersionPlatformState,
} from '@rattlebell/contract/index-document';
import type { Lockfile } from '@rattlebell/contract/lockfile';
import type {
  DependencyListName,
  Manifest,
  ManifestDependencyLists,
  PlatformWaiver,
} from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { DependencyCombination } from '@rattlebell/contract/platform-checks';
import type { RattleRevision, ToolchainIdentity } from '@rattlebell/contract/toolchains';
import type { Version } from '@rattlebell/contract/versions';
import type { MissingCombination } from '@rattlebell/resolver/search';

import {
  findCountingPlatformCheck,
  getVersionPlatformState,
  isVersionResolvable,
  listAcceptedCombinations,
} from '@rattlebell/contract/index-document';
import { findDependencyList, getPlatformWaiver } from '@rattlebell/contract/manifest';
import { formatPackageVersionDisplayName, getPackageScope, listPackageEntries } from '@rattlebell/contract/names';

import { findLockedRegistryPackage } from '../lib/locked-packages.ts';
import { getProjectToolchain } from '../toolchain/host.ts';

type VersionRefusalYanked = {
  kind: 'yanked';
};

export type VersionRefusalTooYoung = {
  kind: 'too-young';
  // An ISO time.
  comesOfAgeAt: string;
};

type VersionRefusalNotAcceptedOtherRattle = {
  kind: 'not-accepted';
  state: 'accepted-elsewhere';
  acceptedRattle: RattleRevision;
  // The Rattle the version was judged for.
  judgedRattle: RattleRevision;
};

type VersionRefusalNotAcceptedState = {
  kind: 'not-accepted';
  state: Exclude<UnacceptedVersionPlatformState, 'accepted-elsewhere'>;
};

export type VersionRefusalNotAccepted = VersionRefusalNotAcceptedOtherRattle | VersionRefusalNotAcceptedState;

// The index document of the package holds no entry for the version.
type VersionRefusalNotListed = {
  kind: 'not-listed';
};

type VersionRefusalUnpublished = {
  kind: 'unpublished';
};

// The platform accepted the version, which declares dependencies, and no accepted check lists with which ones.
type VersionRefusalCombinationsUnlisted = {
  kind: 'combinations-unlisted';
};

// Why the platform lets a version into no graph.
export type AcceptanceRefusal = VersionRefusalNotAccepted | VersionRefusalCombinationsUnlisted;

// Why the index document offers no version: it lists none, or it lists one that is unpublished.
export type UnavailableVersionRefusal = VersionRefusalNotListed | VersionRefusalUnpublished;

// Why a published version that satisfies the ranges is no candidate.
export type CandidateRefusal = AcceptanceRefusal | VersionRefusalYanked | VersionRefusalTooYoung;

// What holds back a version whose platform state is accepted. The holder of a missing combination can be the version
// itself or another package of the graph.
export type CombinationRefusal = VersionRefusalCombinationsUnlisted | MissingCombination;

// Every reason that holds a version back, of a resolution or of a lockfile.
type VersionRefusal =
  | CandidateRefusal
  | MissingCombination
  | UnavailableVersionRefusal;

export type RefusedVersion<TRefusal extends VersionRefusal> = {
  version: Version;
  reason: TRefusal;
};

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

// As many digits of a commit as git shows at least.
const SHORT_REVISION_LENGTH = 7;

const unacceptedPlatformStateTexts: Record<VersionRefusalNotAcceptedState['state'], string> = {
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
export const findReleaseAgeRefusal = (params: {
  root: Manifest;
  now: Date;
  name: PackageName;
  publishedAt: string;
}): VersionRefusalTooYoung | null =>
{
  const exclusions = listReleaseAgeExclusions(params.name);
  const excluded = params.root.minimumReleaseAgeExclude.some((exclusion) => exclusions.includes(exclusion));

  if (params.root.minimumReleaseAgeHours === 0 || excluded)
  {
    return null;
  }

  const comesOfAgeAtMs = Date.parse(params.publishedAt) + params.root.minimumReleaseAgeHours * MILLISECONDS_PER_HOUR;

  if (comesOfAgeAtMs <= params.now.getTime())
  {
    return null;
  }

  return { kind: 'too-young', comesOfAgeAt: new Date(comesOfAgeAtMs).toISOString() };
};

// The one rule of the platform for a version: null only when the platform accepted it with the toolchain, or without
// one, with the toolchain of its newest answer.
export const findPlatformRefusal = (params: {
  document: IndexDocument;
  version: IndexVersion;
  toolchain: ToolchainIdentity | null;
}): VersionRefusalNotAccepted | null =>
{
  const state = getVersionPlatformState(params.document, params.version, params.toolchain);

  if (state === 'accepted')
  {
    return null;
  }

  if (state !== 'accepted-elsewhere')
  {
    return { kind: 'not-accepted', state: state };
  }

  const countingCheck = findCountingPlatformCheck(params.version, params.toolchain);

  if (countingCheck === null || params.toolchain === null)
  {
    throw new Error(`${params.document.name} ${params.version.version} is accepted elsewhere without a check.`);
  }

  return {
    kind: 'not-accepted',
    state: state,
    acceptedRattle: countingCheck.rattle,
    judgedRattle: params.toolchain.rattle,
  };
};

// Why the platform lets the version into no graph at all, whatever the graph holds.
export const findAcceptanceRefusal = (params: {
  document: IndexDocument;
  version: IndexVersion;
  toolchain: ToolchainIdentity | null;
}): AcceptanceRefusal | null =>
{
  const platformRefusal = findPlatformRefusal(params);

  if (platformRefusal !== null)
  {
    return platformRefusal;
  }

  return listAcceptedCombinations(params.version, params.toolchain).length === 0
    ? { kind: 'combinations-unlisted' }
    : null;
};

// The one judge of what an entry of the root lifts. That an accepted version needs no waiver is the business of
// findAcceptanceRefusal, so a package without an entry stays bound by its accepted combinations.
export const isPlatformRuleWaived = (params: {
  waiver: PlatformWaiver;
  version: Version;
  state: VersionPlatformState;
}): boolean =>
{
  switch (params.waiver.kind)
  {
    case 'none':
      return false;
    case 'unsafe':
      return params.state !== 'refused';
    case 'failed-proof':
      return params.version === params.waiver.version;
  }
};

export const isIndexVersionWaived = (params: {
  root: ManifestDependencyLists;
  name: PackageName;
  document: IndexDocument;
  version: IndexVersion;
  toolchain: ToolchainIdentity | null;
}): boolean =>
{
  return isPlatformRuleWaived({
    waiver: getPlatformWaiver(params.root, params.name),
    version: params.version.version,
    state: getVersionPlatformState(params.document, params.version, params.toolchain),
  });
};

// The list whose entry waives the platform rule for the name, for a reader that knows no state of a version; null for
// a name without such an entry.
export const findWaivingList = (root: ManifestDependencyLists, name: PackageName): DependencyListName | null =>
{
  return getPlatformWaiver(root, name).kind === 'none' ? null : findDependencyList(root, name);
};

// null also for a version the entry of its name in the root lifts.
export const findBindingAcceptanceRefusal = (params: {
  root: Manifest;
  name: PackageName;
  document: IndexDocument;
  version: IndexVersion;
}): AcceptanceRefusal | null =>
{
  const toolchain = getProjectToolchain(params.root);

  if (isIndexVersionWaived({ ...params, toolchain: toolchain }))
  {
    return null;
  }

  return findAcceptanceRefusal({ document: params.document, version: params.version, toolchain: toolchain });
};

// The list whose entry lets in one of the versions held back: an entry of unsafeDependencies takes no refused version,
// so it helps only where another one stands among them.
export const getHelpingList = (
  heldBack: RefusedVersion<VersionRefusal>[],
): 'unsafeDependencies' | 'failedProofDependencies' =>
{
  const areAllRefused = heldBack.every(({ reason }) => reason.kind === 'not-accepted' && reason.state === 'refused');

  return areAllRefused ? 'failedProofDependencies' : 'unsafeDependencies';
};

export const isCombinationRefusal = (refusal: VersionRefusal): refusal is CombinationRefusal =>
{
  return refusal.kind === 'combinations-unlisted' || refusal.kind === 'combination-missing';
};

// An unpublished version keeps its entry and its checks, so its platform state says nothing against it.
export const findUnavailableVersionRefusal = (
  indexed: IndexVersion | null,
): UnavailableVersionRefusal | null =>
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

export const formatRattle = (rattle: RattleRevision): string =>
{
  return `Rattle ${rattle.slice(0, SHORT_REVISION_LENGTH)}`;
};

const formatPlatformRefusal = (refusal: VersionRefusalNotAccepted): string =>
{
  if (refusal.state !== 'accepted-elsewhere')
  {
    return unacceptedPlatformStateTexts[refusal.state];
  }

  return `proved with ${formatRattle(refusal.acceptedRattle)}, this project uses ${formatRattle(refusal.judgedRattle)}`;
};

// The version was judged for the toolchain of the project.
export const formatVersionRefusal = (refusal: VersionRefusal): string =>
{
  switch (refusal.kind)
  {
    case 'yanked':
      return 'yanked';
    case 'too-young':
      return `younger than the minimum release age until ${refusal.comesOfAgeAt}`;
    case 'not-accepted':
      return formatPlatformRefusal(refusal);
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

// The version was judged for a Rattle the project does not use yet, so the text does not say that it does.
export const formatUnprovedVersion = (refused: RefusedVersion<VersionRefusal>): string =>
{
  const refusal = refused.reason;

  if (refusal.kind !== 'not-accepted' || refusal.state !== 'accepted-elsewhere')
  {
    return formatRefusedVersion(refused);
  }

  return `${refused.version} (proved with ${formatRattle(refusal.acceptedRattle)}, not with ${
    formatRattle(refusal.judgedRattle)
  })`;
};

export const formatRefusedVersions = (versions: RefusedVersion<VersionRefusal>[]): string =>
{
  return versions.map(formatRefusedVersion).join(', ');
};

// null for a version the document does not list.
export const findIndexVersion = (document: IndexDocument, version: Version): IndexVersion | null =>
{
  return document.versions.find((candidate) => candidate.version === version) ?? null;
};

export const listPublishedVersions = (document: IndexDocument): IndexVersion[] =>
{
  return document.versions.filter((version) => version.state === 'published');
};

// The lock lifts only the yank of its own version. A version its entry in the root lifts stays a candidate, where its
// platform tier orders it.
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

  return findReleaseAgeRefusal({
    root: params.context.root,
    now: params.context.now,
    name: params.name,
    publishedAt: params.version.publishedAt,
  });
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
