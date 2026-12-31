import type { ContractChange, ContractChangeTier } from '@rattlebell/contracts-comparison/contract-change';

import { toOneLine, toVersionNoticeLine } from '@rattlebell/contract/foreign-text';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import {
  contractChangeTiers,
  getWorstTier,
  listWeakeningChanges,
} from '@rattlebell/contracts-comparison/contract-change';

import type { ContractReview, ReviewedPackage } from '../resolve/contracts/contract-review.ts';
import type { HeldBackPackage } from '../resolve/contracts/held-back-packages.ts';
import type { Block, DetailedLine, OutputReader, RichText } from './blocks.ts';
import type { ChangeLine } from './contract-changes.ts';
import type { UnreadEntry } from './finding-blocks.ts';

import { formatCount } from '../lib/format-count.ts';
import { formatLeftOutVersion } from '../resolve/contracts/contract-review.ts';
import { buildStatus, parseProse, shouldShowDetail } from './blocks.ts';
import { buildChangeLine, comparisonLimitsNote, tierGroups } from './contract-changes.ts';
import {
  formatReadList,
  formatReviewNotice,
  groupFindings,
  LISTED_ITEM_MAX_COUNT,
  listFindingBlocks,
  listGroupedFindingBlocks,
  listUnreadBlocks,
} from './finding-blocks.ts';
import { formatPackageCount } from './install-report.ts';
import { formatPackageMove } from './package-changes.ts';

// The changes of one tier in one package.
type WeakenedPackage = {
  reviewed: ReviewedPackage;
  tier: ContractChangeTier;
  // At least one.
  changes: ContractChange[];
};

const formatReviewedMove = (reviewed: ReviewedPackage): string =>
{
  return formatPackageMove({ name: reviewed.name, from: reviewed.previousVersion, to: reviewed.version });
};

const listComparedWeakenings = ({ comparison }: ReviewedPackage): ContractChange[] =>
{
  return comparison.kind === 'compared' ? listWeakeningChanges(comparison) : [];
};

const listWeakenedPackages = (packages: ReviewedPackage[]): WeakenedPackage[] =>
{
  return packages.flatMap((reviewed) =>
  {
    const changesByTier = Map.groupBy(listComparedWeakenings(reviewed), (change) => change.tier);

    return [...changesByTier].map(([tier, changes]): WeakenedPackage =>
    {
      return { reviewed: reviewed, tier: tier, changes: changes };
    });
  });
};

const buildMovedChangeLine = (reviewed: ReviewedPackage, change: ContractChange): ChangeLine =>
{
  const { text, details } = buildChangeLine(change);

  return { text: `${formatReviewedMove(reviewed)}: ${text}`, details: details };
};

const buildWeakenedLines = (weakened: WeakenedPackage, reader: OutputReader): (RichText | DetailedLine)[] =>
{
  const { reviewed, changes } = weakened;
  const shownChanges = shouldShowDetail(reader) ? changes : changes.slice(0, LISTED_ITEM_MAX_COUNT);
  const lines = shownChanges.map((change) => buildMovedChangeLine(reviewed, change));
  const restCount = changes.length - shownChanges.length;

  if (restCount === 0)
  {
    return lines;
  }

  const restText = formatCount(restCount, 'more change', 'more changes');

  return [
    ...lines,
    parseProse(`${formatReviewedMove(reviewed)}: ${restText}, which \`${reviewed.diffCommand}\` lists`),
  ];
};

const formatWeakenedCount = (items: WeakenedPackage[]): string =>
{
  const changeCount = items.reduce((count, item) => count + item.changes.length, 0);

  return `${formatCount(changeCount, 'change', 'changes')} in ${formatPackageCount(items.length)}`;
};

const listWeakenedBlocks = (packages: ReviewedPackage[], reader: OutputReader): Block[] =>
{
  const groupedPackages = groupFindings({
    groups: tierGroups,
    items: listWeakenedPackages(packages),
    getGroupName: (weakened) => weakened.tier,
  });

  return listGroupedFindingBlocks({
    // The update went through, so nothing here reads as a failure of it.
    groupedFindings: groupedPackages.map(({ group, items }) =>
    {
      return { group: { ...group, state: 'noted' }, items: items };
    }),
    formatItemCount: formatWeakenedCount,
    buildLines: (weakened) => buildWeakenedLines(weakened, reader),
  });
};

const listUncomparedEntries = (packages: ReviewedPackage[]): UnreadEntry[] =>
{
  return packages.flatMap((reviewed): UnreadEntry[] =>
  {
    const { comparison } = reviewed;

    return comparison.kind === 'compared'
      ? []
      : [{
        nameText: formatReviewedMove(reviewed),
        reason: toOneLine(comparison.reason),
        fix: toOneLine(comparison.fix),
      }];
  });
};

const listReviewedBlocks = (packages: ReviewedPackage[], reader: OutputReader): Block[] =>
{
  const uncompared = listUncomparedEntries(packages);
  const blocks = [
    ...listWeakenedBlocks(packages, reader),
    ...listUnreadBlocks(`Could not compare the contracts of ${formatPackageCount(uncompared.length)}`, uncompared),
  ];

  if (blocks.length > 0 || packages.length === 0)
  {
    return blocks;
  }

  return [
    buildStatus({
      state: 'done',
      title: `No update weakens a contract: compared ${formatPackageCount(packages.length)}`,
    }),
  ];
};

const listWorstChangeLines = (cause: ReviewedPackage, change: ContractChange): RichText[] =>
{
  const { text, details } = buildMovedChangeLine(cause, change);

  return [`${tierGroups[change.tier].title}: ${text}`, ...details];
};

const listCauseLines = (cause: ReviewedPackage): RichText[] =>
{
  const { comparison } = cause;

  switch (comparison.kind)
  {
    case 'compared':
    {
      const [worstChange, ...restChanges] = listWeakeningChanges(comparison);
      const worstLines = worstChange === undefined ? [] : listWorstChangeLines(cause, worstChange);
      const restText = restChanges.length === 0
        ? ''
        : `${formatCount(restChanges.length, 'more change', 'more changes')} may take something from a caller. `;

      return [...worstLines, parseProse(`${restText}\`${cause.diffCommand}\` shows every change`)];
    }
    case 'not-compared':
      return [
        `Not compared: ${formatReviewedMove(cause)}: ${toOneLine(comparison.reason)}`,
        parseProse(`Fix: ${toOneLine(comparison.fix)}`),
      ];
  }
};

const listFurtherCauseLines = (heldBack: HeldBackPackage, reader: OutputReader): string[] =>
{
  const furtherTexts = heldBack.causes.slice(1).map(formatLeftOutVersion);

  if (furtherTexts.length === 0)
  {
    return [];
  }

  return [`Left out as well: ${formatReadList(furtherTexts, reader)}`];
};

const formatHeldBackHeadline = (heldBack: HeldBackPackage, isDryRun: boolean): string =>
{
  const { name, lockedVersion, tookVersion, heldBackVersion } = heldBack;
  const movedText = tookVersion === lockedVersion
    ? `${formatPackageDisplayName(name)} ${isDryRun ? 'would stay' : 'stays'} at ${lockedVersion}`
    : formatPackageMove({ name: name, from: lockedVersion, to: tookVersion });

  return `${movedText}, held back from ${heldBackVersion}`;
};

// Which version keeps the package back: the first one left out, named with its package where that is another one, and
// the others left out as well. Where no rule of the resolver tells which one it is, no package is named as the one.
const listKeepingLines = (heldBack: HeldBackPackage, reader: OutputReader): RichText[] =>
{
  if (!heldBack.isCauseKnown)
  {
    const causeTexts = heldBack.causes.map(formatLeftOutVersion);

    return [`Nothing tells which version left out keeps it back: ${formatReadList(causeTexts, reader)}`];
  }

  const [cause] = heldBack.causes;

  return [
    ...(cause.name === heldBack.name ? [] : [`${formatPackageDisplayName(cause.name)} keeps it back`]),
    ...listCauseLines(cause),
    ...listFurtherCauseLines(heldBack, reader),
  ];
};

const formatTakingText = (heldBack: HeldBackPackage, isDryRun: boolean): string =>
{
  const takeText = `\`${heldBack.updateCommand}\` takes ${heldBack.heldBackVersion}`;

  switch (heldBack.updateCommandProject)
  {
    case 'updated':
      return isDryRun ? `After the update, ${takeText} anyway` : `${takeText} anyway`;
    case 'previous':
      // A dry run leaves the project as it was before the update.
      return isDryRun ? `${takeText} anyway` : `On the project from before this update, ${takeText}`;
  }
};

const buildHeldBackLine = (params: {
  heldBack: HeldBackPackage;
  isDryRun: boolean;
  reader: OutputReader;
}): DetailedLine =>
{
  return {
    text: formatHeldBackHeadline(params.heldBack, params.isDryRun),
    details: [
      ...listKeepingLines(params.heldBack, params.reader),
      // The message stands last, so what a stranger wrote passes for no word of bell.
      ...params.heldBack.fixedAdvisories.map(({ name: affectedName, version, advisory }) =>
      {
        const affectedText = formatPackageVersionDisplayName(affectedName, version);

        return `Left out with it: the fix of the security advisory ${advisory.id} (${advisory.severity}), which reaches ${affectedText}: ${
          toVersionNoticeLine(advisory.message)
        }`;
      }),
      parseProse(formatTakingText(params.heldBack, params.isDryRun)),
    ],
  };
};

// What the update did to the contracts the project relies on; none where no package moved and none was held back.
export const listContractReviewBlocks = (params: {
  contracts: ContractReview;
  // null without --no-weaker-contracts.
  heldBack: HeldBackPackage[] | null;
  isDryRun: boolean;
  reader: OutputReader;
}): Block[] =>
{
  const heldBack = params.heldBack ?? [];
  const causes = heldBack.flatMap((entry) => entry.causes);
  const hasComparison = [...params.contracts.packages, ...causes].some((reviewed) =>
  {
    return reviewed.comparison.kind === 'compared';
  });

  return [
    ...listReviewedBlocks(params.contracts.packages, params.reader),
    ...listFindingBlocks({
      state: 'attention',
      items: heldBack,
      formatTitle: (count) => `Held back for their contracts: ${formatPackageCount(count)}`,
      buildLines: (entry) =>
      {
        return [buildHeldBackLine({ heldBack: entry, isDryRun: params.isDryRun, reader: params.reader })];
      },
      note: null,
    }),
    ...(hasComparison ? [comparisonLimitsNote] : []),
  ];
};

// The one line before the files of the project are written; null where no compared contract weakened.
export const formatContractNotice = (contracts: ContractReview): string | null =>
{
  // What breaks callers first, so the limit of the list never hides it behind a lesser change.
  const packageTexts = contractChangeTiers.flatMap((tier) =>
  {
    return contracts.packages
      .filter((reviewed) => getWorstTier({ changes: listComparedWeakenings(reviewed) }) === tier)
      .map((reviewed) => `${formatReviewedMove(reviewed)} (${tierGroups[tier].title.toLowerCase()})`);
  });

  return formatReviewNotice('Weakens a contract, or may', packageTexts);
};
