import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { RangeRequirement } from '@rattlebell/resolver/search';
import type {
  AcceptanceRefusal,
  RefusedVersion,
  ReleaseAgeWait,
  YoungVersions,
} from '@rattlebell/resolver/version-refusals';

import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { findOwnEntry, formatPackageDisplayName } from '@rattlebell/contract/names';
import { buildCaretRange, compareVersions } from '@rattlebell/contract/versions';
import { formatShortList } from '@rattlebell/resolver/format-limited-list';
import {
  formatRefusedVersion,
  formatReleaseAgeExclusions,
  formatTakenFrom,
} from '@rattlebell/resolver/version-refusals';

import type { TakingCall } from './release-age-exclusion.ts';
import type { HeldBackWaiver, ProjectRangeChange } from './resolution-errors.ts';

import { formatAdvisoryFixCommand, formatUpdateCommand } from '../lib/dependency-lists.ts';
import { formatTakingCall, listTakingCalls } from './release-age-exclusion.ts';
import { formatKeepingOut, formatRangeChange, formatWaiverCommand } from './resolution-errors.ts';

export type HeldFixAge = {
  wait: ReleaseAgeWait;
  // What minimumReleaseAgeExclude needs for the graph to stand now.
  entries: string[];
  // What the graph of the fix holds that is too young: the fix itself, or others it needs.
  youngVersions: YoungVersions;
};

type HeldFixReasonTooYoung = {
  kind: 'too-young';
  version: Version;
  releaseAge: HeldFixAge;
};

type HeldFixReasonOutOfRange = {
  kind: 'out-of-range';
  version: Version;
  rangeChanges: ProjectRangeChange[];
  // null where the ranges alone hold the version back.
  releaseAge: HeldFixAge | null;
};

type HeldFixReasonKeptOut = {
  kind: 'kept-out';
  version: Version;
  // The ranges of registry packages, which no change of the project mends.
  requirements: RangeRequirement[];
};

type HeldFixReasonYanked = {
  kind: 'yanked';
  versions: Version[];
};

type HeldFixReasonNotAccepted = {
  kind: 'not-accepted';
  // The one the command of the waiver is about.
  version: Version;
  versions: RefusedVersion<AcceptanceRefusal>[];
  // For the user alone, who decides to build with such a version, so it never stands among the steps.
  waiver: HeldBackWaiver;
  // What keeps the version out beside the platform and which no waiver lifts; empty where the waiver is enough.
  requirements: RangeRequirement[];
};

// An advisory reaches every published version, or every newer one where the fix took an older version.
type HeldFixReasonNonePublished = {
  kind: 'none-published';
};

type HeldFixReasonNoGraph = {
  kind: 'no-graph';
  version: Version;
  // Whether the search ran out of tries, so a graph may still exist.
  hasGivenUp: boolean;
};

// Why no version without an advisory took the place of a locked one. The fields keep their names, those of the entries of
// rangeChanges and requirements included, because scripts read them from the --json result.
export type HeldFixReason =
  | HeldFixReasonTooYoung
  | HeldFixReasonOutOfRange
  | HeldFixReasonKeptOut
  | HeldFixReasonYanked
  | HeldFixReasonNotAccepted
  | HeldFixReasonNonePublished
  | HeldFixReasonNoGraph;

type FixStepCommand = {
  kind: 'command';
  command: string;
};

type FixStepEdit = {
  kind: 'edit';
  // A sentence.
  text: string;
};

export type FixStep = FixStepCommand | FixStepEdit;

export type HeldFix = {
  name: PackageName;
  lockedVersion: Version;
  // The older version the fix moves it to meanwhile; null where it stays locked.
  tookVersion: Version | null;
  reason: HeldFixReason;
  // In the order to take them; empty where only the owner of a package or the waiver of the reason helps.
  steps: FixStep[];
};

type FixStepParams = {
  manifest: ProjectManifest;
  // The value of --registry the commands need, null for none.
  registry: string | null;
  name: PackageName;
  // Of HeldFix.
  tookVersion: Version | null;
  reason: HeldFixReason;
  // The one of findYoungCall where it lets the graph of the reason stand, else null.
  youngCall: TakingCall | null;
};

const isRootRangeChange = (change: ProjectRangeChange): boolean =>
{
  return change.kind === 'declared' && change.requirement.requester.kind === 'root';
};

const formatProjectRangeChange = (manifest: ProjectManifest, change: ProjectRangeChange): string =>
{
  const { name, version } = change.accepted;

  if (change.kind === 'override' && findOwnEntry(manifest.overrides, name) === null)
  {
    return `Add "${name}": "${
      buildCaretRange(version)
    }" to overrides in ${MANIFEST_FILE_NAME}, which then holds in place of every range on ${
      formatPackageDisplayName(name)
    }.`;
  }

  return formatRangeChange(change);
};

// The call that takes the versions, null where the project does not list one of them itself. Also null where they stand
// in several lists: each call resolves the project before the next one ran, so none stands by itself.
const findTakingCall = (
  manifest: ProjectManifest,
  versions: { name: PackageName; version: Version; }[],
): TakingCall | null =>
{
  const [call, ...furtherCalls] = listTakingCalls(manifest, versions) ?? [];

  return call === undefined || furtherCalls.length > 0 ? null : call;
};

const listRootVersions = (rangeChanges: ProjectRangeChange[]): ProjectRangeChange['accepted'][] =>
{
  return rangeChanges.filter(isRootRangeChange).map((change) => change.accepted);
};

// The call of bell add --allow-young that may take the version of the reason now. Only a resolution tells whether it
// does, since the call takes the newest versions, also one an advisory reaches. null also where the project has to
// change by hand first, since nothing can resolve that project yet.
export const findYoungCall = (params: Pick<FixStepParams, 'manifest' | 'name' | 'reason'>): TakingCall | null =>
{
  switch (params.reason.kind)
  {
    case 'too-young':
      return findTakingCall(params.manifest, [{ name: params.name, version: params.reason.version }]);
    case 'out-of-range':
      return params.reason.releaseAge === null || !params.reason.rangeChanges.every(isRootRangeChange)
        ? null
        : findTakingCall(params.manifest, [
          ...listRootVersions(params.reason.rangeChanges).filter((accepted) => accepted.name !== params.name),
          { name: params.name, version: params.reason.version },
        ]);
    case 'kept-out':
    case 'yanked':
    case 'not-accepted':
    case 'none-published':
    case 'no-graph':
      return null;
  }
};

const listClosingSteps = (params: FixStepParams): FixStep[] =>
{
  // Also after a call that moves the package itself, which takes the newest version of its range, and another advisory
  // may reach that one.
  const auditStep: FixStep = { kind: 'command', command: formatAdvisoryFixCommand(params.registry) };

  if (params.tookVersion === null)
  {
    return [auditStep];
  }

  // No advisory reaches the older version, so the audit alone would leave the package at that lock. So may a call of
  // bell add --allow-young that names it, where it needs no young version.
  const updateCommand = formatUpdateCommand({ options: {}, registry: params.registry, names: [params.name] });

  return [{ kind: 'command', command: updateCommand }, auditStep];
};

// The edits first, so the call after them resolves a project that holds all of them.
const listProjectChangeSteps = (
  params: FixStepParams,
  changes: Omit<HeldFixReasonOutOfRange, 'kind'>,
): FixStep[] =>
{
  const call = params.youngCall ?? findTakingCall(params.manifest, listRootVersions(changes.rangeChanges));
  const editedChanges = call === null
    ? changes.rangeChanges
    : changes.rangeChanges.filter((change) => !isRootRangeChange(change));
  const steps = editedChanges.map((change): FixStep =>
  {
    return { kind: 'edit', text: formatProjectRangeChange(params.manifest, change) };
  });

  if (changes.releaseAge !== null && params.youngCall === null)
  {
    steps.push({ kind: 'edit', text: `Add ${formatReleaseAgeExclusions(changes.releaseAge.entries)}.` });
  }

  if (call !== null)
  {
    steps.push({
      kind: 'command',
      command: formatTakingCall({
        call: call,
        options: params.youngCall === null ? {} : { 'allow-young': true },
        registry: params.registry,
      }),
    });
  }

  return [...steps, ...listClosingSteps(params)];
};

// One per package whose range is in the way.
const listReplacementSteps = (name: PackageName, reason: HeldFixReasonKeptOut): FixStep[] =>
{
  return reason.requirements.map((requirement): FixStep =>
  {
    return {
      kind: 'edit',
      text: formatRangeChange({
        kind: 'registry',
        requester: requirement.requester,
        accepted: [{ name: name, version: reason.version }],
      }),
    };
  });
};

export const listFixSteps = (params: FixStepParams): FixStep[] =>
{
  switch (params.reason.kind)
  {
    case 'too-young':
      return listProjectChangeSteps(params, { ...params.reason, rangeChanges: [] });
    case 'out-of-range':
      return listProjectChangeSteps(params, params.reason);
    case 'kept-out':
      return [...listReplacementSteps(params.name, params.reason), ...listClosingSteps(params)];
    case 'yanked':
    case 'not-accepted':
    case 'none-published':
    case 'no-graph':
      return [];
  }
};

// Such as "the range ^1.0.0 from http 1.0.0 keeps out", for a version to follow.
const formatRangesKeepingOut = (requirements: RangeRequirement[]): string =>
{
  return `the ${requirements.length === 1 ? 'range' : 'ranges'} ${formatKeepingOut(requirements)}`;
};

const formatUnaffectedVersion = (version: Version, lockedVersion: Version): string =>
{
  return compareVersions(version, lockedVersion) < 0
    ? `${version}, an older version no advisory reaches`
    : `${version}, which no advisory reaches`;
};

// Follows "because" or a label, and names from when an install takes the version, with the young ones it needs.
export const formatFixWait = (params: {
  name: PackageName;
  lockedVersion: Version;
  // The one that waits.
  version: Version;
  youngVersions: YoungVersions;
}): string =>
{
  return `the minimum release age keeps out ${formatUnaffectedVersion(params.version, params.lockedVersion)}. ${
    formatTakenFrom(params.name, params.youngVersions)
  }`;
};

// What follows "because", up to the last period.
const formatHeldFixReason = (held: HeldFix): string =>
{
  const { name, reason, lockedVersion } = held;

  switch (reason.kind)
  {
    case 'too-young':
      return formatFixWait({
        name: name,
        lockedVersion: lockedVersion,
        version: reason.version,
        youngVersions: reason.releaseAge.youngVersions,
      });
    case 'out-of-range':
    {
      const rangesText = `the ranges of the dependencies keep out ${
        formatUnaffectedVersion(reason.version, lockedVersion)
      }`;

      return reason.releaseAge === null
        ? `${rangesText}.`
        : `${rangesText}, and so does the minimum release age. Once the ranges admit it, the age still counts. ${
          formatTakenFrom(name, reason.releaseAge.youngVersions)
        }`;
    }
    case 'kept-out':
      return `${formatRangesKeepingOut(reason.requirements)} ${
        formatUnaffectedVersion(reason.version, lockedVersion)
      }.`;
    case 'yanked':
      return `every version without an advisory that this project could take is yanked: ${
        formatShortList(reason.versions)
      }.`;
    case 'not-accepted':
      return `every version without an advisory that this project could take is held back: ${
        formatShortList(reason.versions.map(formatRefusedVersion))
      }.`;
    case 'none-published':
      return held.tookVersion === null
        ? 'an advisory reaches every published version.'
        : 'an advisory reaches every newer published version.';
    case 'no-graph':
    {
      const versionText = formatUnaffectedVersion(reason.version, lockedVersion);

      return reason.hasGivenUp
        ? `the search for versions that fit together with ${versionText}, gave up; it found none, and it did not prove that there are none.`
        : `no versions were found that fit together with ${versionText}.`;
    }
  }
};

const formatHeldFixCause = (held: HeldFix): string =>
{
  const outcomeText = held.tookVersion === null
    ? 'Stays locked'
    : `Moved to ${held.tookVersion}, an older version`;

  return `${outcomeText}, because ${formatHeldFixReason(held)}`;
};

const formatWaiver = (held: HeldFix, reason: HeldFixReasonNotAccepted): string =>
{
  const texts = [formatWaiverCommand(held.name, reason.waiver)];

  if (reason.requirements.length > 0)
  {
    texts.push(
      `That is not enough: ${
        formatRangesKeepingOut(reason.requirements)
      } that version as well, and the command does not change this.`,
    );
  }

  // No more than that it can, since a caret range admits other versions beside this one, also a newer one where the
  // locked version is a prerelease.
  if (compareVersions(reason.version, held.lockedVersion) < 0)
  {
    texts.push('The command can take an older version.');
  }

  return [...texts, reason.waiver.warningText].join(' ');
};

// A sentence, with the command in backticks.
export const formatFixStep = (step: FixStep): string =>
{
  return step.kind === 'command' ? `Run \`${step.command}\`.` : step.text;
};

// Why the fix is held, as the first text, with the waiver where one helps, then the steps. Each is one line of prose,
// with every command in backticks.
export const listHeldFixTexts = (held: HeldFix): string[] =>
{
  const waiverTexts = held.reason.kind === 'not-accepted' ? [formatWaiver(held, held.reason)] : [];

  return [formatHeldFixCause(held), ...waiverTexts, ...held.steps.map(formatFixStep)];
};
