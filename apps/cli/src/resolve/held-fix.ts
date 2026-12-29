import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { RangeRequirement } from '@rattlebell/resolver/search';
import type { AcceptanceRefusal, RefusedVersion, ReleaseAgeWait } from '@rattlebell/resolver/version-refusals';

import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { findOwnEntry, formatPackageDisplayName } from '@rattlebell/contract/names';
import { buildCaretRange } from '@rattlebell/contract/versions';
import {
  formatRefusedVersion,
  formatReleaseAgeEnd,
  formatReleaseAgeExclusions,
  formatVersionList,
} from '@rattlebell/resolver/version-refusals';

import type { HeldBackWaiver, ProjectRangeChange } from './resolution-errors.ts';

import { formatAdvisoryFixCommand } from '../lib/dependency-lists.ts';
import { listTakingCommands } from './release-age-exclusion.ts';
import { formatKeepingOut, formatRangeChange } from './resolution-errors.ts';

export type HeldFixAge = {
  wait: ReleaseAgeWait;
  // What minimumReleaseAgeExclude needs for the graph to stand now.
  entries: string[];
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

// Why no version without an advisory took the place of a locked one.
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
  reason: HeldFixReason;
  // Whether the graph of the reason gives the package a young version, its own or one below it.
  needsYoungVersion: boolean;
};

// What the project changes so that a graph with the version stands.
type ProjectChanges = {
  version: Version;
  rangeChanges: ProjectRangeChange[];
  releaseAge: HeldFixAge | null;
};

// The texts of resolution-errors.ts name these calls of bell without backticks, as every error does.
const errorCallExpression = /bell (?:info \S+|add .* --(?:unsafe|allow-failed-proof)(?=\.))/gu;

const quoteErrorCalls = (errorText: string): string =>
{
  return errorText.replaceAll(errorCallExpression, '`$&`');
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

  return quoteErrorCalls(formatRangeChange(change));
};

// The call that takes the versions, null where the project does not list one of them itself. Also null where they stand
// in several lists: each call resolves the project before the next one ran, so none stands by itself.
const findTakingCommand = (params: {
  manifest: ProjectManifest;
  registry: string | null;
  versions: { name: PackageName; version: Version; }[];
  isYoungTaken: boolean;
}): string | null =>
{
  const [command, ...furtherCommands] = listTakingCommands({
    manifest: params.manifest,
    versions: params.versions,
    options: params.isYoungTaken ? { 'allow-young': true } : {},
    registry: params.registry,
  }) ?? [];

  return command === undefined || furtherCommands.length > 0 ? null : command;
};

// The edits first, so the call after them resolves a project that holds all of them.
const listProjectChangeSteps = (params: FixStepParams, changes: ProjectChanges): FixStep[] =>
{
  const rootVersions = changes.rangeChanges.filter(isRootRangeChange).map((change) => change.accepted);
  const youngCommand = changes.releaseAge !== null && params.needsYoungVersion
    ? findTakingCommand({
      manifest: params.manifest,
      registry: params.registry,
      versions: [
        ...rootVersions.filter((accepted) => accepted.name !== params.name),
        { name: params.name, version: changes.version },
      ],
      isYoungTaken: true,
    })
    : null;
  const command = youngCommand ?? findTakingCommand({
    manifest: params.manifest,
    registry: params.registry,
    versions: rootVersions,
    isYoungTaken: false,
  });
  const editedChanges = command === null
    ? changes.rangeChanges
    : changes.rangeChanges.filter((change) => !isRootRangeChange(change));
  const steps = editedChanges.map((change): FixStep =>
  {
    return { kind: 'edit', text: formatProjectRangeChange(params.manifest, change) };
  });

  if (changes.releaseAge !== null && youngCommand === null)
  {
    steps.push({ kind: 'edit', text: `Add ${formatReleaseAgeExclusions(changes.releaseAge.entries)}.` });
  }

  if (command !== null)
  {
    steps.push({ kind: 'command', command: command });
  }

  return steps;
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
  // Also after a call that moves the package itself, which takes the newest version of its range, and another advisory
  // may reach that one.
  const auditStep: FixStep = { kind: 'command', command: formatAdvisoryFixCommand(params.registry) };

  switch (params.reason.kind)
  {
    case 'too-young':
      return [...listProjectChangeSteps(params, { ...params.reason, rangeChanges: [] }), auditStep];
    case 'out-of-range':
      return [...listProjectChangeSteps(params, params.reason), auditStep];
    case 'kept-out':
      return [...listReplacementSteps(params.name, params.reason), auditStep];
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

// What follows "because".
const formatHeldFixReason = (held: HeldFix): string =>
{
  const { reason } = held;

  switch (reason.kind)
  {
    case 'too-young':
      return `the minimum release age keeps out ${reason.version}, which no advisory reaches, until ${
        formatReleaseAgeEnd(reason.releaseAge.wait)
      }`;
    case 'out-of-range':
    {
      const rangesText = `the ranges of the dependencies keep out ${reason.version}, which no advisory reaches`;

      return reason.releaseAge === null
        ? rangesText
        : `${rangesText}, and so does the minimum release age until ${formatReleaseAgeEnd(reason.releaseAge.wait)}`;
    }
    case 'kept-out':
      return `${formatRangesKeepingOut(reason.requirements)} ${reason.version}, which no advisory reaches`;
    case 'yanked':
      return `every version without an advisory that this project could take is yanked: ${
        formatVersionList(reason.versions)
      }`;
    case 'not-accepted':
      return `every version without an advisory that this project could take is held back: ${
        formatVersionList(reason.versions.map(formatRefusedVersion))
      }`;
    case 'none-published':
      return held.tookVersion === null
        ? 'an advisory reaches every published version'
        : 'an advisory reaches every newer published version';
    case 'no-graph':
      return reason.hasGivenUp
        ? `the search for versions that fit together with ${reason.version}, which no advisory reaches, gave up; it found none, and it did not prove that there are none`
        : `no versions were found that fit together with ${reason.version}, which no advisory reaches`;
  }
};

const formatHeldFixCause = (held: HeldFix): string =>
{
  const outcomeText = held.tookVersion === null
    ? 'Stays locked'
    : `Moved to ${held.tookVersion}, an older version`;

  return `${outcomeText}, because ${formatHeldFixReason(held)}.`;
};

const formatWaiver = (reason: HeldFixReasonNotAccepted): string =>
{
  const texts = [quoteErrorCalls(reason.waiver.commandText)];

  if (reason.requirements.length > 0)
  {
    texts.push(
      `That is not enough: ${
        formatRangesKeepingOut(reason.requirements)
      } that version as well, and the command does not change this.`,
    );
  }

  return [...texts, reason.waiver.warningText].join(' ');
};

// Why the fix is held, as the first text, with the waiver where one helps, then the steps. Each is one line of prose,
// with every command in backticks.
export const listHeldFixTexts = (held: HeldFix): string[] =>
{
  const waiverTexts = held.reason.kind === 'not-accepted' ? [formatWaiver(held.reason)] : [];
  const stepTexts = held.steps.map((step) => step.kind === 'command' ? `Run \`${step.command}\`.` : step.text);

  return [formatHeldFixCause(held), ...waiverTexts, ...stepTexts];
};
