import type {
  Capability,
  CapabilityFinding,
  CapabilityFunction,
  CapabilityGain,
  InheritedCapability,
  UnknownCapabilityReason,
} from '@rattlebell/contract/capabilities';
import type { PackageName } from '@rattlebell/contract/names';

import type { CapabilitiesResult, ListedPackage } from '../resolve/capabilities/capability-list.ts';
import type { CapabilityReview, GainedPackage } from '../resolve/capabilities/capability-review.ts';
import type { UncheckedPackage } from '../resolve/locked-versions.ts';
import type { Block, OutputReader, RichText, TreeNode } from './blocks.ts';

import { toOneLine } from '@rattlebell/contract/foreign-text';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { formatLimitedList } from '@rattlebell/resolver/version-refusals';

import { formatSourcePlace } from '../resolve/answer-text.ts';
import { buildAside, buildNote, parseAsideProse, shouldShowDetail } from './blocks.ts';
import { listFindingBlocks } from './finding-blocks.ts';
import { formatPackageCount, listUncheckedBlocks } from './install-report.ts';

const capabilityTexts: Record<Capability, string> = {
  'any-io': 'any IO',
  'contract-io': 'IO under a contract',
  'foreign-code': 'foreign code',
};

const unknownReasonTexts: Record<UnknownCapabilityReason, string> = {
  'not-read': 'the compiler did not read it',
  'foreign-code': 'it holds foreign code, which can do anything',
  'incomplete-contract': 'the compiler could not read a contract it inherits',
  'not-proved': 'it is not proved, and only a proof finds IO that nothing marks',
};

// A person reads this many names in a line without --verbose.
const LISTED_NAME_MAX_COUNT = 5;

type StatedCapability = {
  capability: Capability;
  state: 'present' | 'absent' | 'unknown';
};

// What a line calls a capability that is absent or unknown. What is known of any IO holds for the IO of a contract too,
// so that one gets no line of its own, null, and where it is present any IO is the rest.
const findMissingText = (capability: Capability, stated: StatedCapability[]): string | null =>
{
  switch (capability)
  {
    case 'any-io':
      return stated.some((entry) => entry.capability === 'contract-io' && entry.state === 'present')
        ? 'other IO'
        : 'IO';
    case 'contract-io':
      return null;
    case 'foreign-code':
      return capabilityTexts['foreign-code'];
  }
};

const buildLeaf = (text: RichText): TreeNode =>
{
  return { text: text, children: [] };
};

const listAbsentNodes = (stated: StatedCapability[]): TreeNode[] =>
{
  const texts = stated
    .filter((entry) => entry.state === 'absent')
    .map((entry) => findMissingText(entry.capability, stated))
    .filter((text) => text !== null)
    .map((text) => `no ${text}`);

  return texts.length === 0 ? [] : [buildLeaf(buildAside(texts.join(', ')))];
};

const formatCapabilityFunction = (capabilityFunction: CapabilityFunction): string =>
{
  return `${toOneLine(capabilityFunction.path)} in ${formatSourcePlace(capabilityFunction.place)}`;
};

const formatFirstFunction = (functions: CapabilityFunction[]): string =>
{
  return formatLimitedList({ texts: functions.map(formatCapabilityFunction), limit: 1, separator: ', ' });
};

const listOwnNodes = (own: CapabilityFinding[], reader: OutputReader): TreeNode[] =>
{
  if (own.some((finding) => finding.state === 'unknown' && finding.reason === 'not-read'))
  {
    return [buildLeaf(`unknown: ${unknownReasonTexts['not-read']}`)];
  }

  const presentNodes = own.flatMap((finding): TreeNode[] =>
  {
    if (finding.state !== 'present')
    {
      return [];
    }

    const capabilityText = capabilityTexts[finding.capability];

    return shouldShowDetail(reader)
      ? [{ text: capabilityText, children: finding.functions.map(formatCapabilityFunction).map(buildLeaf) }]
      : [buildLeaf(`${capabilityText}: ${formatFirstFunction(finding.functions)}`)];
  });
  const unknownNodes = own.flatMap((finding): TreeNode[] =>
  {
    const text = findMissingText(finding.capability, own);

    return finding.state !== 'unknown' || text === null
      ? []
      : [buildLeaf(`${text} unknown: ${unknownReasonTexts[finding.reason]}`)];
  });

  return [...presentNodes, ...unknownNodes, ...listAbsentNodes(own)];
};

const formatNames = (names: PackageName[], reader: OutputReader): string =>
{
  return formatLimitedList({
    texts: names.map(formatPackageDisplayName),
    limit: shouldShowDetail(reader) ? names.length : LISTED_NAME_MAX_COUNT,
    separator: ', ',
  });
};

// None where nothing below the package does anything, as below one without a dependency.
const listInheritedNodes = (inherited: InheritedCapability[], reader: OutputReader): TreeNode[] =>
{
  const nodes = inherited.flatMap((entry): TreeNode[] =>
  {
    if (entry.state === 'absent')
    {
      return [];
    }

    const namesText = formatNames(entry.packages, reader);

    if (entry.state === 'present')
    {
      return [buildLeaf(`${capabilityTexts[entry.capability]}: ${namesText}`)];
    }

    const text = findMissingText(entry.capability, inherited);

    return text === null ? [] : [buildLeaf(`${text} unknown: ${namesText}`)];
  });

  return nodes.length === 0
    ? []
    : [{ text: 'through its dependencies', children: [...nodes, ...listAbsentNodes(inherited)] }];
};

const buildListedPackageText = (listed: ListedPackage): RichText =>
{
  const versionText = formatPackageVersionDisplayName(listed.name, listed.version);

  return listed.source === 'path'
    ? [{ role: 'content', text: versionText }, ...buildAside(' from a path')]
    : versionText;
};

// One line for each reason, with every package it holds for and its fix.
const listUnreadBlocks = (unread: UncheckedPackage[]): Block[] =>
{
  const groups = Map.groupBy(unread, (entry) => `${entry.error.message}\n${entry.error.fix}`);

  return listFindingBlocks({
    state: 'attention',
    items: [...groups.values()],
    formatTitle: () => `Could not read what ${formatPackageCount(unread.length)} may do`,
    buildLines: (group) =>
    {
      const namesText = group.map((entry) => formatPackageDisplayName(entry.name)).join(', ');

      return group.slice(0, 1).flatMap((entry): RichText[] =>
      {
        return [`${namesText}: ${entry.error.message}`, parseAsideProse(`Fix: ${entry.error.fix}`)];
      });
    },
    note: null,
  });
};

export const listCapabilitiesBlocks = (result: CapabilitiesResult, reader: OutputReader): Block[] =>
{
  const roots = result.packages.map((listed): TreeNode =>
  {
    return {
      text: buildListedPackageText(listed),
      children: [...listOwnNodes(listed.own, reader), ...listInheritedNodes(listed.throughDependencies, reader)],
    };
  });

  return [
    { kind: 'tree', roots: roots },
    ...listUnreadBlocks(result.unread),
    ...listUncheckedBlocks(result.unchecked),
    buildNote(buildAside('The compiler never says whether a package reads the environment or starts threads')),
  ];
};

const formatGainedPackage = (gained: GainedPackage): string =>
{
  const versionText = formatPackageVersionDisplayName(gained.name, gained.version);

  if (gained.isNew)
  {
    return `${versionText}, new`;
  }

  if (gained.previousVersion === null)
  {
    return `${versionText}, from a path before`;
  }

  return gained.previousVersion === gained.version
    ? `${versionText}, with other versions below it`
    : `${formatPackageVersionDisplayName(gained.name, gained.previousVersion)} → ${gained.version}`;
};

// null for a gain another one of the package speaks for.
const findGainText = (gain: CapabilityGain, gains: CapabilityGain[]): string | null =>
{
  if (gain.state === 'present')
  {
    return capabilityTexts[gain.capability];
  }

  const text = findMissingText(gain.capability, gains);

  return text === null ? null : `${text} unknown`;
};

const formatGainCause = (gain: CapabilityGain): string =>
{
  if (gain.state === 'unknown')
  {
    return `since ${unknownReasonTexts[gain.reason]}`;
  }

  const beforeText = gain.before === 'unknown' ? 'unknown before, ' : '';

  return `${beforeText}by ${formatFirstFunction(gain.functions)}`;
};

const listGainLines = (gained: GainedPackage): string[] =>
{
  return gained.gains.flatMap((gain): string[] =>
  {
    const text = findGainText(gain, gained.gains);

    return text === null ? [] : [`${formatGainedPackage(gained)}: ${text}, ${formatGainCause(gain)}`];
  });
};

// What a review says after the install; none where every package was read and none gained something.
export const listCapabilityReviewBlocks = (review: CapabilityReview): Block[] =>
{
  return [
    ...listFindingBlocks({
      state: 'attention',
      items: review.gained,
      formatTitle: (count) => `Gained a capability: ${formatPackageCount(count)}`,
      buildLines: listGainLines,
      note: parseAsideProse(
        'A capability is no fault. Look at the function before you trust the version; `bell capabilities --verbose` names each one',
      ),
    }),
    ...listUnreadBlocks(review.unread),
  ];
};

// The one line before the files of the project are written; null where nothing was gained.
export const formatCapabilityNotice = (review: CapabilityReview): string | null =>
{
  if (review.gained.length === 0)
  {
    return null;
  }

  const packageTexts = review.gained.map((gained) =>
  {
    const gainTexts = gained.gains.map((gain) => findGainText(gain, gained.gains)).filter((text) => text !== null);

    return `${formatGainedPackage(gained)} (${gainTexts.join(', ')})`;
  });

  return `Gained a capability: ${
    formatLimitedList({ texts: packageTexts, limit: LISTED_NAME_MAX_COUNT, separator: '; ' })
  }`;
};
