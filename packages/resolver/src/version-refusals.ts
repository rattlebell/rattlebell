import type { DependencyCombination } from '@rattlebell/contract/checks';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ManifestDependencyLists, ProjectManifest, WaivingListName } from '@rattlebell/contract/manifest';
import type { PackageName, Scope } from '@rattlebell/contract/names';
import type {
  PackageDocument,
  PackageVersion,
  VersionAdvisory,
  VersionCheckJudgment,
} from '@rattlebell/contract/package-document';
import type { Version } from '@rattlebell/contract/versions';

import { formatCompilerText } from '@rattlebell/contract/compilers';
import { quoteForeignLine, toVersionNoticeLine } from '@rattlebell/contract/foreign-text';
import { MINIMUM_RELEASE_AGE_DEFAULT_HOURS } from '@rattlebell/contract/limits';
import { findLockedRegistryPackage } from '@rattlebell/contract/lockfile';
import { findDependencyList, MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import {
  findOwnEntry,
  formatPackageVersionDisplayName,
  getPackageScope,
  listPackageEntries,
} from '@rattlebell/contract/names';
import {
  getVersionCheckJudgment,
  isVersionAffected,
  isVersionResolvable,
  listAdvisoriesLeftBehind,
  listCountingCombinations,
} from '@rattlebell/contract/package-document';
import {
  compareVersions,
  findNewestVersion,
  isPrerelease,
  sortVersionsNewestFirst,
} from '@rattlebell/contract/versions';

import type { MissingCombination } from './search.ts';

import { formatLimitedList, formatShortList } from './format-limited-list.ts';
import { formatRelativeTime } from './format-relative-time.ts';

type VersionRefusalYanked = {
  kind: 'yanked';
};

// How long the minimum release age still holds a version back.
export type ReleaseAgeWait = {
  // An ISO time.
  comesOfAgeAt: string;
  // From the time of the run until then, since the text of a result has no clock.
  remainingMs: number;
};

export type VersionRefusalTooYoung = ReleaseAgeWait & {
  kind: 'too-young';
  // Why the version is not proved for the compiler that counts, which an entry of the root lifts; null when it is proved.
  acceptanceRefusal: AcceptanceRefusal | null;
};

// Every state of a version but accepted holds it back.
type HeldBackState = Exclude<VersionCheckJudgment['state'], 'accepted'>;

type VersionRefusalNotAcceptedOtherCompiler = {
  kind: 'not-accepted';
  state: 'accepted-elsewhere';
  acceptedCompiler: CompilerIdentity;
  // The compiler the version was judged for.
  judgedCompiler: CompilerIdentity;
};

type VersionRefusalNotAcceptedState = {
  kind: 'not-accepted';
  state: Exclude<HeldBackState, 'accepted-elsewhere'>;
};

export type VersionRefusalNotAccepted = VersionRefusalNotAcceptedOtherCompiler | VersionRefusalNotAcceptedState;

// The document of the package holds no entry for the version.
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

// Why the document of a package offers no version: it lists none, or it lists one that is unpublished.
export type UnavailableVersionRefusal = VersionRefusalNotListed | VersionRefusalUnpublished;

// Why a published version that satisfies the ranges is no candidate.
export type CandidateRefusal = AcceptanceRefusal | VersionRefusalYanked | VersionRefusalTooYoung;

// What holds back a version of an accepted combination.
export type CombinedVersionRefusal = CandidateRefusal | UnavailableVersionRefusal;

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

// A version the minimum release age holds back, in a graph that stands without that rule.
export type YoungVersion = RefusedVersion<VersionRefusalTooYoung> & {
  name: PackageName;
  // An ISO time.
  publishedAt: string;
};

export type YoungVersions = [YoungVersion, ...YoungVersion[]];

// A version younger than the minimum release age that does not wait for it, because it closes an advisory.
export type YoungFix = {
  name: PackageName;
  version: Version;
  // An ISO time.
  publishedAt: string;
  // Of getVersionAgeMs, since the text of a result has no clock.
  ageMs: number;
  // Never empty. Each reaches an older version and not this one, the nearest older version first.
  closedAdvisories: VersionAdvisory[];
};

type HeldBackVersionsYanked = {
  kind: 'yanked';
  versions: PackageVersion[];
};

type HeldBackVersionsNotAccepted = {
  kind: 'not-accepted';
  // Without the yanked ones among them.
  versions: RefusedVersion<AcceptanceRefusal>[];
};

type HeldBackVersionsTooYoung = {
  kind: 'too-young';
  // Every one of them, at least one of them too young.
  versions: RefusedVersion<CandidateRefusal>[];
};

// Versions of a package of which none is a candidate, by the refusal that counts for all of them.
export type HeldBackVersions = HeldBackVersionsYanked | HeldBackVersionsNotAccepted | HeldBackVersionsTooYoung;

export type ReleaseAgeSettings = Pick<ProjectManifest, 'minimumReleaseAgeHours' | 'minimumReleaseAgeExclude'>;

// What the root says of the versions below it.
export type SearchRoot = ManifestDependencyLists & ReleaseAgeSettings & Pick<ProjectManifest, 'overrides'>;

type YoungVersionRuleWait = {
  kind: 'wait';
};

type YoungVersionRuleOffer = {
  kind: 'offer';
  // The whole call that takes the version, in its backticks, with what its caller adds to it.
  callText: string;
};

type YoungVersionRuleTake = {
  kind: 'take';
};

// What a command does about a version that is too young: it leaves it out, names the call that takes it in the error, or
// takes it.
export type YoungVersionRule = YoungVersionRuleWait | YoungVersionRuleOffer | YoungVersionRuleTake;

// Of a search whose outcome no command words as an error, so it has no call to offer.
export type YoungVersionSearchRule = Exclude<YoungVersionRule, YoungVersionRuleOffer>;

// For a command with --allow-young.
export const buildYoungVersionRule = (params: {
  isYoungTaken: boolean;
  // The call with the option, as an offer names it.
  takingCallText: string;
}): YoungVersionRule =>
{
  return params.isYoungTaken ? { kind: 'take' } : { kind: 'offer', callText: params.takingCallText };
};

// The versions a caller leaves out for a reason of its own. They still count where another version is judged.
export type IsVersionHidden = (name: PackageName, version: PackageVersion) => boolean;

// What decides whether a version is a candidate, beside its entry in the document of its package.
export type CandidateContext = {
  root: SearchRoot;
  // The one the project locks, whose answer counts first; null for a project without a pin.
  compiler: CompilerIdentity | null;
  now: Date;
  young: YoungVersionRule;
  // take is for a command that installs nothing and runs nothing of the package. A yanked version is still taken last.
  yanked: 'refuse' | 'take';
  // Whose age counts as met: those this machine keeps already, and in a search for what an install takes after a wait
  // the young ones that came of age by then. Empty for the install of a project itself.
  ageMetVersions: DependencyCombination;
  locked: LockfileFormat2 | null;
  // Beside those of locked, whose yank a lock lifts, such as that of an earlier lockfile; empty for a project of one
  // lockfile.
  yankLiftedVersions: DependencyCombination;
  isVersionHidden: IsVersionHidden;
};

// For a package that no project asks for.
export const projectlessRoot: SearchRoot = {
  dependencies: {},
  unsafeDependencies: {},
  failedProofDependencies: {},
  overrides: {},
  minimumReleaseAgeHours: MINIMUM_RELEASE_AGE_DEFAULT_HOURS,
  minimumReleaseAgeExclude: [],
};

// For a caller that offers every published version.
export const hideNoVersion: IsVersionHidden = () =>
{
  return false;
};

// An omitted field takes the value for a package that no project asks for. By default, a version that is too young or
// yanked is not taken.
export const buildCandidateContext = (
  params: Pick<CandidateContext, 'now'> & Partial<CandidateContext>,
): CandidateContext =>
{
  return {
    root: projectlessRoot,
    compiler: null,
    young: { kind: 'wait' },
    yanked: 'refuse',
    ageMetVersions: {},
    locked: null,
    yankLiftedVersions: {},
    isVersionHidden: hideNoVersion,
    ...params,
  };
};

const MILLISECONDS_PER_HOUR = 3_600_000;

// How much of a missing combination a text names, so it stays readable whatever the registry lists.
const COMBINATION_MAX_COUNT = 5;
const COMBINED_DEPENDENCY_MAX_COUNT = 3;

const heldBackStateTexts: Record<VersionRefusalNotAcceptedState['state'], string> = {
  'pending': 'its check at the platform still runs',
  'not-checked': 'the platform has not checked it, and checks it only when somebody asks',
  'refused': 'the platform refused its proof',
  'uncheckable': 'the platform cannot check it, which is no fault found in it',
  'undecided': 'undecided at the platform',
};

// The lists of the root whose entry takes a version in the state. A person who allowed a failed proof saw it, so that
// entry still holds while the version is checked anew, but it says nothing of a version the platform cannot check.
const liftingListsByState: Record<HeldBackState, WaivingListName[]> = {
  'pending': ['unsafeDependencies', 'failedProofDependencies'],
  'not-checked': ['unsafeDependencies', 'failedProofDependencies'],
  'refused': ['failedProofDependencies'],
  'uncheckable': ['unsafeDependencies'],
  'undecided': ['unsafeDependencies', 'failedProofDependencies'],
  'accepted-elsewhere': ['unsafeDependencies', 'failedProofDependencies'],
};

const buildScopeExclusion = (scope: Scope): `${Scope}__*` =>
{
  return `${scope}__*`;
};

// The entries of minimumReleaseAgeExclude that each admit the package.
const listReleaseAgeExclusions = (name: PackageName): string[] =>
{
  const scope = getPackageScope(name);

  return scope === null ? [name] : [name, buildScopeExclusion(scope)];
};

// The fewest entries of minimumReleaseAgeExclude that admit all of the packages: that of the scope for two or more of
// one scope.
export const buildReleaseAgeExclusions = (names: PackageName[]): ReleaseAgeSettings['minimumReleaseAgeExclude'] =>
{
  const exclusions = names.map((name): ReleaseAgeSettings['minimumReleaseAgeExclude'][number] =>
  {
    const scope = getPackageScope(name);
    const isScopeShared = scope !== null && names.filter((other) => getPackageScope(other) === scope).length > 1;

    return isScopeShared ? buildScopeExclusion(scope) : name;
  });

  return [...new Set(exclusions)];
};

// What a text adds, and where to, such as "json" to minimumReleaseAgeExclude in rattlebell.json.
export const formatReleaseAgeExclusions = (exclusions: string[]): string =>
{
  const exclusionsText = exclusions.map((exclusion) => `"${exclusion}"`).join(', ');

  return `${exclusionsText} to minimumReleaseAgeExclude in ${MANIFEST_FILE_NAME}`;
};

// Never below 0: the clock of the registry may run ahead, and no version comes out at a time to come.
export const getVersionAgeMs = (publishedAt: string, now: Date): number =>
{
  return Math.max(0, now.getTime() - Date.parse(publishedAt));
};

// null when the settings admit a version of this time already, by its age alone: findBindingReleaseAgeWait says whether
// an install waits for the version.
export const findReleaseAgeWait = (params: {
  settings: ReleaseAgeSettings;
  now: Date;
  name: PackageName;
  publishedAt: string;
}): ReleaseAgeWait | null =>
{
  const exclusions = listReleaseAgeExclusions(params.name);
  const excluded = params.settings.minimumReleaseAgeExclude.some((exclusion) => exclusions.includes(exclusion));

  if (params.settings.minimumReleaseAgeHours === 0 || excluded)
  {
    return null;
  }

  const comesOfAgeAtMs = Date.parse(params.publishedAt)
    + params.settings.minimumReleaseAgeHours * MILLISECONDS_PER_HOUR;
  const remainingMs = comesOfAgeAtMs - params.now.getTime();

  return remainingMs <= 0 ? null : { comesOfAgeAt: new Date(comesOfAgeAtMs).toISOString(), remainingMs: remainingMs };
};

// The one rule of the platform for a version: null only when the platform accepted it with the compiler, or without one,
// with the compiler of the answer that counts for a reader without a pin.
export const findPlatformRefusal = (
  version: PackageVersion,
  compiler: CompilerIdentity | null,
): VersionRefusalNotAccepted | null =>
{
  const judgment = getVersionCheckJudgment(version, compiler);

  switch (judgment.state)
  {
    case 'accepted':
      return null;
    case 'accepted-elsewhere':
      return {
        kind: 'not-accepted',
        state: judgment.state,
        acceptedCompiler: judgment.check.compiler,
        judgedCompiler: judgment.judgedCompiler,
      };
    case 'pending':
    case 'refused':
    case 'uncheckable':
    case 'undecided':
    case 'not-checked':
      return { kind: 'not-accepted', state: judgment.state };
  }
};

// Why the platform lets the version into no graph at all, whatever the graph holds.
export const findAcceptanceRefusal = (
  version: PackageVersion,
  compiler: CompilerIdentity | null,
): AcceptanceRefusal | null =>
{
  const platformRefusal = findPlatformRefusal(version, compiler);

  if (platformRefusal !== null)
  {
    return platformRefusal;
  }

  return listCountingCombinations(version, compiler).length === 0 ? { kind: 'combinations-unlisted' } : null;
};

// The list whose entry waives the platform rule for the name, null for a name without such an entry. Which versions the
// entry lifts is the business of isVersionWaived.
export const findWaivingList = (root: ManifestDependencyLists, name: PackageName): WaivingListName | null =>
{
  const list = findDependencyList(root, name);

  return list === 'dependencies' ? null : list;
};

// The one judge of what an entry of the root lifts. That an accepted version needs no waiver is the business of
// findAcceptanceRefusal, so a package without an entry stays bound by its accepted combinations.
export const isVersionWaived = (params: {
  root: ManifestDependencyLists;
  compiler: CompilerIdentity | null;
  name: PackageName;
  version: PackageVersion;
}): boolean =>
{
  const list = findWaivingList(params.root, params.name);

  if (list === null)
  {
    return false;
  }

  if (
    list === 'failedProofDependencies'
    && findOwnEntry(params.root.failedProofDependencies, params.name) !== params.version.version
  )
  {
    return false;
  }

  const refusal = findPlatformRefusal(params.version, params.compiler);

  return refusal === null || liftingListsByState[refusal.state].includes(list);
};

// null also for a version the entry of its name in the root lifts.
export const findBindingAcceptanceRefusal = (params: {
  root: ManifestDependencyLists;
  compiler: CompilerIdentity | null;
  name: PackageName;
  version: PackageVersion;
}): AcceptanceRefusal | null =>
{
  return isVersionWaived(params) ? null : findAcceptanceRefusal(params.version, params.compiler);
};

// The list whose entry lets in one of the versions held back: failedProofDependencies only where unsafeDependencies
// takes none of them.
export const getHelpingList = (heldBack: RefusedVersion<VersionRefusal>[]): WaivingListName =>
{
  const isUnsafeHelping = heldBack.some(({ reason }) =>
  {
    return reason.kind !== 'not-accepted' || liftingListsByState[reason.state].includes('unsafeDependencies');
  });

  return isUnsafeHelping ? 'unsafeDependencies' : 'failedProofDependencies';
};

export const isCombinationRefusal = (refusal: VersionRefusal): refusal is CombinationRefusal =>
{
  return refusal.kind === 'combinations-unlisted' || refusal.kind === 'combination-missing';
};

// An unpublished version keeps its entry and its checks, so its platform state says nothing against it.
export const findUnavailableVersionRefusal = (
  indexed: PackageVersion | null,
): UnavailableVersionRefusal | null =>
{
  if (indexed === null)
  {
    return { kind: 'not-listed' };
  }

  return indexed.state === 'unpublished' ? { kind: 'unpublished' } : null;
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

const formatPlatformRefusal = (refusal: VersionRefusalNotAccepted): string =>
{
  if (refusal.state !== 'accepted-elsewhere')
  {
    return heldBackStateTexts[refusal.state];
  }

  return `proved with ${formatCompilerText(refusal.acceptedCompiler)}, this project uses ${
    formatCompilerText(refusal.judgedCompiler)
  }`;
};

// The end of a wait, for a program and for a person.
export const formatReleaseAgeEnd = (wait: ReleaseAgeWait): string =>
{
  return `${wait.comesOfAgeAt}, ${formatRelativeTime(wait.remainingMs)}`;
};

// When the last of the versions is old enough.
export const getLastReleaseAgeEnd = (youngVersions: YoungVersions): ReleaseAgeWait =>
{
  const [first, ...further] = youngVersions;

  return further.reduce<ReleaseAgeWait>(
    (last, young) => young.reason.remainingMs > last.remainingMs ? young.reason : last,
    first.reason,
  );
};

// From when an install takes the version of the name, which needs each of the young versions. Its own version is not
// among them where it waits for the others alone.
export const formatTakenFrom = (name: PackageName, youngVersions: YoungVersions): string =>
{
  const otherTexts = youngVersions
    .filter((young) => young.name !== name)
    .map((young) => formatPackageVersionDisplayName(young.name, young.version));
  const otherListText = formatShortList(otherTexts);
  const isYoungItself = otherTexts.length < youngVersions.length;
  const togetherText = otherTexts.length === 0
    ? ''
    : ` together with ${otherListText}, which ${otherTexts.length === 1 ? 'is' : 'are'} too young${
      isYoungItself ? ' as well' : ''
    },`;

  return `An install takes it${togetherText} from ${formatReleaseAgeEnd(getLastReleaseAgeEnd(youngVersions))}.`;
};

// How a user goes on where a version is too young; what only the caller can say follows as sentences of its own.
export const formatReleaseAgeWaitFix = (end: ReleaseAgeWait, young: YoungVersionRule): string =>
{
  const waitText = `Run the command again after ${formatReleaseAgeEnd(end)}.`;

  switch (young.kind)
  {
    case 'offer':
      return `${waitText} Or do not wait: run ${young.callText}.`;
    case 'wait':
    case 'take':
      return waitText;
  }
};

// Without whether the version is proved, for a place that says so itself.
export const formatReleaseAgeWait = (wait: ReleaseAgeWait): string =>
{
  return `younger than the minimum release age until ${formatReleaseAgeEnd(wait)}`;
};

// The version was judged for the compiler of the project.
export const formatVersionRefusal = (refusal: VersionRefusal): string =>
{
  switch (refusal.kind)
  {
    case 'yanked':
      return 'yanked';
    case 'too-young':
      return refusal.acceptanceRefusal === null
        ? `proved, but ${formatReleaseAgeWait(refusal)}`
        : `${formatVersionRefusal(refusal.acceptanceRefusal)}; ${formatReleaseAgeWait(refusal)}`;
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

// The version was judged for a compiler the project does not use yet, so the text does not say that it does.
export const formatUnprovedVersion = (refused: RefusedVersion<VersionRefusal>): string =>
{
  const refusal = refused.reason;

  if (refusal.kind !== 'not-accepted' || refusal.state !== 'accepted-elsewhere')
  {
    return formatRefusedVersion(refused);
  }

  return `${refused.version} (proved with ${formatCompilerText(refusal.acceptedCompiler)}, not with ${
    formatCompilerText(refusal.judgedCompiler)
  })`;
};

export const formatRefusedVersions = (versions: RefusedVersion<VersionRefusal>[]): string =>
{
  return versions.map(formatRefusedVersion).join(', ');
};

// Follows a version or its state with a leading space; empty for a version that is not yanked.
export const formatYankNote = (version: PackageVersion): string =>
{
  return version.yank === null ? '' : ` (${quoteForeignLine(toVersionNoticeLine(version.yank.message))})`;
};

export const formatYankedVersions = (versions: PackageVersion[]): string =>
{
  return formatShortList(
    sortVersionsNewestFirst(versions).map((version) => `${version.version}${formatYankNote(version)}`),
  );
};

// null for a version the document does not list.
export const findListedVersion = (document: PackageDocument, version: Version): PackageVersion | null =>
{
  return document.versions.find((candidate) => candidate.version === version) ?? null;
};

export const listPublishedVersions = (document: PackageDocument): PackageVersion[] =>
{
  return document.versions.filter((version) => version.state === 'published');
};

// The versions a caller may pick from. What a version is judged by, such as the versions between it and an affected one,
// is read from the whole document.
export const listOfferedVersions = (params: {
  context: CandidateContext;
  document: PackageDocument;
}): PackageVersion[] =>
{
  return listPublishedVersions(params.document).filter((version) =>
  {
    return !params.context.isVersionHidden(params.document.name, version);
  });
};

type VersionToJudge = {
  context: CandidateContext;
  // As the registry sent it, never without some of its versions.
  document: PackageDocument;
  version: PackageVersion;
};

const isLockedVersion = (params: VersionToJudge): boolean =>
{
  return findLockedRegistryPackage(params.context.locked, params.document.name)?.version === params.version.version;
};

const isAgeMet = (params: VersionToJudge): boolean =>
{
  return findOwnEntry(params.context.ageMetVersions, params.document.name) === params.version.version;
};

const findOwnReleaseAgeWait = (params: VersionToJudge): ReleaseAgeWait | null =>
{
  return findReleaseAgeWait({
    settings: params.context.root,
    now: params.context.now,
    name: params.document.name,
    publishedAt: params.version.publishedAt,
  });
};

// The newest older version no advisory reaches that a project could take in place of the version. A lock holds its
// version against one that comes of age after it, so there only those count that were old enough when the version came
// out.
const findNearestRival = (params: VersionToJudge): PackageVersion | null =>
{
  const isLocked = isLockedVersion(params);
  const publishContext: CandidateContext = { ...params.context, now: new Date(params.version.publishedAt) };
  const rivals = params.document.versions.filter((other) =>
  {
    return compareVersions(other.version, params.version.version) < 0
      && isVersionResolvable(other)
      && !isVersionAffected(other)
      && findAcceptanceRefusal(other, params.context.compiler) === null
      && (!isPrerelease(other.version) || isPrerelease(params.version.version))
      && (!isLocked || findOwnReleaseAgeWait({ ...params, context: publishContext, version: other }) === null);
  });

  return findNewestVersion(rivals);
};

// The versions between the nearest rival and this one that an advisory reaches and the project would else keep or take,
// newest first. What the project or this machine holds, it keeps whatever its age and also once it was yanked. Where the
// lock holds this one, the project left them behind already, so what became of them does not count.
const listAffectedVersionsBelow = (params: VersionToJudge): PackageVersion[] =>
{
  const isLocked = isLockedVersion(params);
  const rival = findNearestRival(params);
  // Beside a rival, a project takes an affected prerelease only where its range names one, which nothing here tells.
  // Without a rival, the affected versions are all there is to take below this one, prereleases among them.
  const areAllPrereleasesCounted = isLocked || rival === null || isPrerelease(params.version.version);
  const affectedVersions = params.document.versions.filter((other) =>
  {
    const judged: VersionToJudge = { ...params, version: other };
    // One that came of age in a search for a later install counts here too, as the candidate it is by then.
    const isHeld = isLockedVersion(judged) || isAgeMet(judged);

    // findCandidateRefusal asks findYoungFix, which called this. That ends there, since an affected version that no lock
    // holds is never a fix.
    return compareVersions(other.version, params.version.version) < 0
      && (rival === null || compareVersions(other.version, rival.version) > 0)
      && isVersionAffected(other)
      && (isHeld || areAllPrereleasesCounted || !isPrerelease(other.version))
      && (isHeld || isLocked || findCandidateRefusal(judged) === null);
  });

  return sortVersionsNewestFirst(affectedVersions);
};

// The one rule of which version skips the minimum release age: the nearest one no advisory reaches above a version an
// advisory reaches, once the platform accepted it. null for a version that waits and for one that is old enough. A
// locked version stays a fix while it closes an advisory, also where a further one reaches it, so no install goes back.
export const findYoungFix = (params: VersionToJudge): YoungFix | null =>
{
  if (
    findOwnReleaseAgeWait(params) === null
    || findAcceptanceRefusal(params.version, params.context.compiler) !== null
  )
  {
    return null;
  }

  // Without its advisories, the registry says nothing of whether one reaches the version.
  const isFreeOfAdvisories = params.version.advisories !== undefined && !isVersionAffected(params.version);

  if (!isLockedVersion(params) && !(isVersionResolvable(params.version) && isFreeOfAdvisories))
  {
    return null;
  }

  const leftBehind = listAffectedVersionsBelow(params)
    .flatMap((affected) => listAdvisoriesLeftBehind(affected, params.version));
  // One advisory reaches several versions.
  const closedAdvisories = [...new Map(leftBehind.map((advisory) => [advisory.id, advisory])).values()];

  return closedAdvisories.length === 0 ? null : {
    name: params.document.name,
    version: params.version.version,
    publishedAt: params.version.publishedAt,
    ageMs: getVersionAgeMs(params.version.publishedAt, params.context.now),
    closedAdvisories: closedAdvisories,
  };
};

// How long an install still waits for the version; null for one that is old enough and for a young fix.
export const findBindingReleaseAgeWait = (params: VersionToJudge): ReleaseAgeWait | null =>
{
  const wait = findOwnReleaseAgeWait(params);

  return wait === null || findYoungFix(params) !== null ? null : wait;
};

// A lock lifts only the yank of its own version, the context that of every version. A version its entry in the root
// lifts stays a candidate, where its platform tier orders it.
export const findCandidateRefusal = (params: VersionToJudge): CandidateRefusal | null =>
{
  const { name } = params.document;
  const isYankLifted = params.context.yanked === 'take'
    || isLockedVersion(params)
    || params.version.version === findOwnEntry(params.context.yankLiftedVersions, name);
  const judged = isYankLifted ? { ...params.version, yank: null } : params.version;

  if (!isVersionResolvable(judged))
  {
    return { kind: 'yanked' };
  }

  const acceptanceRefusal = findBindingAcceptanceRefusal({
    root: params.context.root,
    compiler: params.context.compiler,
    name: name,
    version: params.version,
  });

  if (acceptanceRefusal !== null)
  {
    return acceptanceRefusal;
  }

  if (params.context.young.kind === 'take' || isAgeMet(params))
  {
    return null;
  }

  const wait = findBindingReleaseAgeWait(params);

  return wait === null ? null : {
    kind: 'too-young',
    ...wait,
    acceptanceRefusal: findAcceptanceRefusal(params.version, params.context.compiler),
  };
};

// Why a version the platform accepted a package with stands in no new graph; the lock lifts its own yank here as it does
// for a candidate.
export const findCombinedVersionRefusal = (params: {
  context: CandidateContext;
  document: PackageDocument;
  version: Version;
}): CombinedVersionRefusal | null =>
{
  const indexed = findListedVersion(params.document, params.version);
  const unavailableRefusal = findUnavailableVersionRefusal(indexed);

  if (indexed === null || unavailableRefusal !== null)
  {
    return unavailableRefusal;
  }

  return findCandidateRefusal({ context: params.context, document: params.document, version: indexed });
};

// Which refusal counts where every one of the versions, never an empty list, is held back; null when one is a candidate.
// A yank counts before the platform only where it holds back all of them, and the release age wherever it holds back
// one, since waiting is then enough.
export const judgeHeldBackVersions = (
  versions: PackageVersion[],
  findRefusal: (version: PackageVersion) => CandidateRefusal | null,
): HeldBackVersions | null =>
{
  const refused: RefusedVersion<CandidateRefusal>[] = [];
  const unaccepted: RefusedVersion<AcceptanceRefusal>[] = [];

  for (const version of versions)
  {
    const refusal = findRefusal(version);

    if (refusal === null)
    {
      return null;
    }

    refused.push({ version: version.version, reason: refusal });

    if (refusal.kind !== 'yanked' && refusal.kind !== 'too-young')
    {
      unaccepted.push({ version: version.version, reason: refusal });
    }
  }

  if (refused.some(({ reason }) => reason.kind === 'too-young'))
  {
    return { kind: 'too-young', versions: refused };
  }

  return unaccepted.length === 0
    ? { kind: 'yanked', versions: versions }
    : { kind: 'not-accepted', versions: unaccepted };
};

export const listCandidateVersions = (params: {
  context: CandidateContext;
  document: PackageDocument;
}): PackageVersion[] =>
{
  return listOfferedVersions(params).filter((version) =>
  {
    return findCandidateRefusal({ ...params, version: version }) === null;
  });
};
