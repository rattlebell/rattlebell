import type { PackageName } from '@rattlebell/contract/names';

import { formatCompilerText } from '@rattlebell/contract/compilers';
import { toOneLine } from '@rattlebell/contract/foreign-text';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { buildWebPackagePath } from '@rattlebell/contract/web-paths';
import { findFirstReleaseAgeEnd, formatHeldBackVersions } from '@rattlebell/resolver/range-judgment';
import { formatReleaseAgeEnd, formatVersionRefusal } from '@rattlebell/resolver/version-refusals';

import type {
  DescribedVersion,
  EntryJudgment,
  EntryJudgmentJudged,
  NewestVersion,
  PlatformCheck,
} from './entry-judgment.ts';
import type { EntryObstacle, LookupFailure } from './lookup-plan.ts';

import { formatEntryMark } from './mark-text.ts';

const markupCharacterExpression = /[^A-Za-z0-9 ]/gu;

// Each character that could form markup becomes a character reference, which Markdown reads as text alone.
const escapeText = (text: string): string =>
{
  return text.replaceAll(markupCharacterExpression, (character) => `&#${character.codePointAt(0)};`);
};

const formatBold = (text: string): string =>
{
  return `**${escapeText(text)}**`;
};

const formatPlatformCheck = (check: PlatformCheck): string =>
{
  switch (check.kind)
  {
    case 'proved':
      return `proved with ${formatCompilerText(check.compiler)}`;
    case 'refused':
      return formatVersionRefusal(check.refusal);
  }
};

// Empty where a mark says already that the range takes nothing.
const listRangeLines = (judgment: EntryJudgmentJudged): string[] =>
{
  const { rangeJudgment } = judgment;

  switch (rangeJudgment.kind)
  {
    case 'taken':
      return [`The range takes ${formatBold(rangeJudgment.version.version)}.`];
    case 'unsatisfied':
      return [];
    case 'held-back':
    {
      const { heldBack } = rangeJudgment;
      const firstEnd = heldBack.kind === 'too-young'
        ? findFirstReleaseAgeEnd(heldBack.versions.map((refused) => refused.reason))
        : null;

      return firstEnd === null ? [] : [
        `The range takes no version yet. The first one comes of age at ${escapeText(formatReleaseAgeEnd(firstEnd))}.`,
        `Held back: ${escapeText(formatHeldBackVersions(heldBack))}.`,
      ];
    }
  }
};

const formatDescribedLine = (described: DescribedVersion): string =>
{
  return `Platform check of ${formatBold(described.version.version)}: ${
    escapeText(formatPlatformCheck(described.platformCheck))
  }.`;
};

const formatNewestLine = (newest: NewestVersion): string =>
{
  const refusalText = newest.refusal === null ? '' : ` (${escapeText(formatVersionRefusal(newest.refusal))})`;

  return `Newest version: ${formatBold(newest.version)}${refusalText}.`;
};

const listJudgedBlocks = (name: PackageName, judgment: EntryJudgmentJudged): string[] =>
{
  const { described, newest } = judgment;
  const descriptionText = described === null ? '' : escapeText(toOneLine(described.version.description));
  const lines = [
    ...listRangeLines(judgment),
    ...judgment.marks.map((mark) => escapeText(formatEntryMark(name, mark))),
    ...(described === null ? [] : [formatDescribedLine(described)]),
    ...(newest === null ? [] : [formatNewestLine(newest)]),
  ];
  const list = lines.map((line) => `- ${line}`).join('\n');

  return descriptionText === '' ? [list] : [descriptionText, list];
};

const formatUnjudgedReason = (reason: EntryObstacle | LookupFailure, registryOrigin: string | null): string =>
{
  switch (reason.kind)
  {
    case 'path':
      return 'A path dependency: bell takes it from its folder and not from the registry.';
    case 'unreadable-value':
      return 'The value of this entry does not read yet.';
    case 'unreadable-override':
      return 'The override of this package does not read yet, so it is open which range counts.';
    case 'unreadable-rules':
      return `The key \`${reason.key}\` does not read yet, and it decides which versions bell takes.`;
    case 'lookups-off':
      return registryOrigin === null
        ? 'The registry is not asked, because the setting `rattlebell.registry` names none.'
        : 'The registry is not asked, because the setting `rattlebell.registryLookups` is off.';
    case 'registry-failed':
      return `The registry did not answer for this package: ${escapeText(toOneLine(reason.error.message))}`;
    case 'compiler-not-listed':
      return `The registry does not list the compiler ${formatBold(reason.pin)}, so no version can be judged for it.`;
  }
};

const listJudgmentBlocks = (params: {
  name: PackageName;
  judgment: EntryJudgment;
  registryOrigin: string | null;
}): string[] =>
{
  switch (params.judgment.kind)
  {
    case 'judged':
      return listJudgedBlocks(params.name, params.judgment);
    case 'overridden':
      return [`An entry of \`overrides\` replaces this range by ${formatBold(params.judgment.range)}.`];
    case 'unjudged':
      return [formatUnjudgedReason(params.judgment.reason, params.registryOrigin)];
  }
};

// Markdown in which no text of the registry forms a link, an image, or any other markup.
export const formatEntryHover = (params: {
  name: PackageName;
  judgment: EntryJudgment;
  // null where the setting names no registry, so the name has no link.
  registryOrigin: string | null;
}): string =>
{
  const displayName = formatBold(formatPackageDisplayName(params.name));
  const heading = params.registryOrigin === null
    ? displayName
    : `[${displayName}](${params.registryOrigin}${buildWebPackagePath(params.name)})`;

  return [heading, ...listJudgmentBlocks(params)].join('\n\n');
};
