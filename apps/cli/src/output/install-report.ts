import type { LockedPackage } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { VersionAdvisory, YankedVersion } from '@rattlebell/contract/package-document';
import type { YoungFix } from '@rattlebell/resolver/version-refusals';

import { toVersionNoticeLine } from '@rattlebell/contract/foreign-text';
import {
  formatPackageDisplayName,
  formatPackageVersionDisplayName,
  listPackageEntries,
} from '@rattlebell/contract/names';
import { DEPRECATED_VERSION_INSTALLS_TEXT, formatDeprecationLine } from '@rattlebell/contract/version-notice-text';
import { formatRelativeTime } from '@rattlebell/resolver/format-relative-time';
import { formatRefusedVersions, formatTakenFrom, formatVersionRefusal } from '@rattlebell/resolver/version-refusals';

import type { BroughtPackages, InstallReport, InstallResult } from '../commands/install.ts';
import type {
  AdvisoryReport,
  AffectedVersion,
  DeprecatedVersion,
  UnansweredPackage,
  WaivedLockedVersion,
} from '../resolve/locked-versions.ts';
import type { ReleaseAgeExclusion } from '../resolve/release-age-exclusion.ts';
import type { PassedOverPackage, WaitingFix } from '../resolve/resolve.ts';
import type { Block, OutputReader, RichText, StatusRow } from './blocks.ts';

import { formatWaivingListNote } from '../lib/dependency-lists.ts';
import { formatCount } from '../lib/format-count.ts';
import { formatNumber } from '../lib/format-number.ts';
import { CRATE_LINKS_FOLDER_PATH } from '../resolve/crate-links.ts';
import { formatReleaseAgeExclusion } from '../resolve/release-age-exclusion.ts';
import { buildAside, buildStatus, buildStatusRow, parseAsideProse, parseProse, shouldShowDetail } from './blocks.ts';
import { listFindingBlocks } from './finding-blocks.ts';

type CountedText = {
  count: number;
  text: string;
};

// null when every count is 0.
const formatNonzeroCounts = (counts: CountedText[]): string | null =>
{
  const texts = counts.filter((entry) => entry.count > 0).map((entry) => `${formatNumber(entry.count)} ${entry.text}`);

  return texts.length === 0 ? null : texts.join(' · ');
};

const isPathPackage = ([, entry]: [PackageName, LockedPackage]): boolean =>
{
  return entry.source === 'path';
};

export const formatPackageCount = (count: number): string =>
{
  return formatCount(count, 'package', 'packages');
};

export const formatYankedLine = (yanked: YankedVersion): string =>
{
  return `${formatPackageVersionDisplayName(yanked.name, yanked.version)}: ${toVersionNoticeLine(yanked.yank.message)}`;
};

// The summary stands last, so what a publisher wrote passes for no word of bell.
export const formatAffectedLine = (affected: AffectedVersion): string =>
{
  const { fixed, id, message, severity } = affected.advisory;
  const versionText = formatPackageVersionDisplayName(affected.name, affected.version);
  const fixedText = fixed === null ? 'no version fixes it yet' : `fixed in ${fixed}`;

  return `${versionText}: ${id} (${severity}), ${fixedText}: ${toVersionNoticeLine(message)}`;
};

const formatClosedAdvisories = (advisories: VersionAdvisory[]): string =>
{
  return `closes ${advisories.map(({ id, severity }) => `${id} (${severity})`).join(', ')}`;
};

// The summaries stand last, as in formatAffectedLine.
export const formatYoungFix = (fix: YoungFix): string =>
{
  const versionText = formatPackageVersionDisplayName(fix.name, fix.version);
  const ageText = `published ${formatRelativeTime(-fix.ageMs)}`;
  const summariesText = fix.closedAdvisories.map(({ message }) => toVersionNoticeLine(message)).join('; ');

  return `${versionText}, ${ageText}, ${formatClosedAdvisories(fix.closedAdvisories)}: ${summariesText}`;
};

export const formatWaitingFix = (fix: WaitingFix): string =>
{
  const versionText = formatPackageVersionDisplayName(fix.name, fix.version);
  const takenFromText = formatTakenFrom(fix.name, fix.youngVersions);

  return `${versionText} ${formatClosedAdvisories(fix.closedAdvisories)}. ${takenFromText}`;
};

// Two findings of one package count once.
export const formatNamedPackageCount = (items: { name: PackageName; }[]): string =>
{
  return formatPackageCount(new Set(items.map((item) => item.name)).size);
};

const listAffectedBlocks = ({ affected, fixCommand }: AdvisoryReport): Block[] =>
{
  return listFindingBlocks({
    state: 'attention',
    items: affected,
    formatTitle: () => `Reached by a security advisory: ${formatNamedPackageCount(affected)}`,
    buildLines: (item) => [formatAffectedLine(item)],
    note: fixCommand === null
      ? null
      : parseAsideProse(`\`${fixCommand}\` moves to a version no advisory reaches, where the ranges allow one`),
  });
};

export const listYoungFixBlocks = (fixes: YoungFix[]): Block[] =>
{
  return listFindingBlocks({
    state: 'attention',
    items: fixes,
    formatTitle: (count) => `Skipped the minimum release age to close an advisory: ${formatPackageCount(count)}`,
    buildLines: (fix) => [formatYoungFix(fix)],
    note: null,
  });
};

export const listWaitingFixBlocks = (fixes: WaitingFix[]): Block[] =>
{
  return listFindingBlocks({
    state: 'attention',
    items: fixes,
    formatTitle: (count) => `Closes an advisory, but waits for the minimum release age: ${formatPackageCount(count)}`,
    buildLines: (fix) => [formatWaitingFix(fix)],
    note: null,
  });
};

const formatDeprecatedLine = (deprecated: DeprecatedVersion): string =>
{
  return formatDeprecationLine(
    formatPackageVersionDisplayName(deprecated.name, deprecated.version),
    deprecated.deprecation,
  );
};

export const listDeprecatedBlocks = (deprecated: DeprecatedVersion[]): Block[] =>
{
  return listFindingBlocks({
    state: 'attention',
    items: deprecated,
    formatTitle: (count) => `Deprecated: ${formatPackageCount(count)}`,
    buildLines: (item) => [formatDeprecatedLine(item)],
    note: buildAside(DEPRECATED_VERSION_INSTALLS_TEXT),
  });
};

const formatUncheckedLine = (unchecked: UnansweredPackage): string =>
{
  return `${formatPackageDisplayName(unchecked.name)}: its document did not load. ${unchecked.error.message}`;
};

export const listUncheckedBlocks = (unchecked: UnansweredPackage[]): Block[] =>
{
  return listFindingBlocks({
    state: 'attention',
    items: unchecked,
    formatTitle: (count) =>
    {
      return `Could not check ${formatPackageCount(count)} for a yank, an advisory, or the platform checks`;
    },
    buildLines: (item) => [formatUncheckedLine(item)],
    note: null,
  });
};

export const formatWaivedLine = (waived: WaivedLockedVersion): string =>
{
  const refusal = waived.combinationRefusal ?? waived.platformRefusal;
  const reason = refusal === null ? 'the platform accepts it now' : formatVersionRefusal(refusal);
  const versionText = formatPackageVersionDisplayName(waived.name, waived.version);

  return `${versionText}${formatWaivingListNote(waived.list)}: ${reason}`;
};

const formatPassedOverLine = (passed: PassedOverPackage): string =>
{
  const tookText = formatPackageVersionDisplayName(passed.name, passed.version);

  return `took ${tookText}, passed over ${formatRefusedVersions(passed.passedOver)}`;
};

const listReleaseAgeBlocks = (exclusion: ReleaseAgeExclusion | null): Block[] =>
{
  if (exclusion === null)
  {
    return [];
  }

  const versions = formatCount(exclusion.versions.length, 'version is', 'versions are');

  return [
    buildStatus({
      state: 'attention',
      title: `${versions} younger than the minimum release age`,
      lines: [parseProse(formatReleaseAgeExclusion(exclusion))],
    }),
  ];
};

const isWaiverNeeded = (waived: WaivedLockedVersion): boolean =>
{
  return waived.combinationRefusal !== null || waived.platformRefusal !== null;
};

// The locked versions against their documents and the versions the resolution passed over, which every command that
// installs ends with.
export const listInstallAttentionBlocks = (report: InstallReport): Block[] =>
{
  const waived = report.platform.unsafe;

  return [
    ...listFindingBlocks({
      state: 'attention',
      items: report.yanks.yanked,
      formatTitle: (count) => `Yanked, but still locked: ${formatPackageCount(count)}`,
      buildLines: (yanked) => [formatYankedLine(yanked)],
      note: buildAside('A locked version stays installed, but a new resolution does not take it'),
    }),
    ...listAffectedBlocks(report.advisories),
    ...listWaitingFixBlocks(report.waitingFixes),
    ...listYoungFixBlocks(report.youngFixes),
    ...listDeprecatedBlocks(report.deprecated),
    ...listUncheckedBlocks(report.yanks.unchecked),
    ...listFindingBlocks({
      state: 'attention',
      items: waived.filter(isWaiverNeeded),
      formatTitle: (count) => `The project waives the platform check of ${formatPackageCount(count)}`,
      buildLines: (entry) => [formatWaivedLine(entry)],
      note: null,
    }),
    ...listFindingBlocks({
      state: 'attention',
      items: waived.filter((entry) => !isWaiverNeeded(entry)),
      formatTitle: (count) => `No longer in need of a waiver: ${formatPackageCount(count)}`,
      buildLines: (entry) => [formatWaivedLine(entry)],
      note: null,
    }),
    ...listFindingBlocks({
      state: 'attention',
      items: report.passedOver,
      formatTitle: (count) => `Passed over versions of ${formatPackageCount(count)}`,
      buildLines: (passed) => [formatPassedOverLine(passed)],
      note: null,
    }),
    ...listReleaseAgeBlocks(report.releaseAgeExclusion),
  ];
};

export const buildLockfileRow = (detail: string): StatusRow =>
{
  return buildStatusRow({ state: 'done', title: 'Lockfile', detail: detail });
};

export const formatLockfileState = (lockfileChanged: boolean): string =>
{
  return lockfileChanged ? 'written' : 'unchanged';
};

export const buildPackagesRow = (result: BroughtPackages): StatusRow =>
{
  const lockedPackages = listPackageEntries(result.packages);
  const pathCount = lockedPackages.filter(isPathPackage).length;

  return buildStatusRow({
    state: 'done',
    title: formatPackageCount(lockedPackages.length),
    detail: formatNonzeroCounts([
      { count: result.downloaded.length, text: 'downloaded' },
      { count: lockedPackages.length - pathCount - result.downloaded.length, text: 'cached' },
      { count: pathCount, text: 'local' },
    ]),
  });
};

const listLinksRows = (result: InstallResult): StatusRow[] =>
{
  const changedCount = result.links.added.length + result.links.replaced.length;
  const counts = formatNonzeroCounts([
    { count: result.links.added.length, text: 'added' },
    { count: result.links.replaced.length, text: 'replaced' },
    { count: listPackageEntries(result.packages).length - changedCount, text: 'already in place' },
    { count: result.links.removed.length, text: 'removed' },
  ]);

  return counts === null
    ? []
    : [buildStatusRow({ state: 'done', title: 'Links', detail: `${counts} in ${CRATE_LINKS_FOLDER_PATH}` })];
};

const listDownloadedBlocks = (result: InstallResult): Block[] =>
{
  const rows = listPackageEntries(result.packages).flatMap(([name, entry]): RichText[][] =>
  {
    return entry.source === 'registry' && result.downloaded.includes(name)
      ? [[formatPackageDisplayName(name), entry.version]]
      : [];
  });

  return rows.length === 0
    ? []
    : [{ kind: 'section', title: 'Downloaded', body: [{ kind: 'table', header: null, rows: rows }] }];
};

// What an install did, which bell add and bell remove end with.
export const listInstallBlocks = (params: {
  result: InstallResult;
  reader: OutputReader;
  // Stand before the count of the packages.
  firstRows: StatusRow[];
  lockfileState: string;
}): Block[] =>
{
  const { reader, result } = params;

  return [
    {
      kind: 'status',
      rows: [
        ...params.firstRows,
        buildPackagesRow(result),
        buildLockfileRow(params.lockfileState),
        ...(shouldShowDetail(reader) ? listLinksRows(result) : []),
      ],
      body: [],
    },
    ...(reader.isVerbose ? listDownloadedBlocks(result) : []),
    ...listInstallAttentionBlocks(result),
  ];
};
