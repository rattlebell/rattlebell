import type { LockedPackage } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { YankedVersion } from '@rattlebell/contract/package-document';

import {
  formatPackageDisplayName,
  formatPackageVersionDisplayName,
  listPackageEntries,
} from '@rattlebell/contract/names';

import type { InstallReport, InstallResult } from '../commands/install.ts';
import type { DeprecatedVersion, UncheckedPackage, WaivedLockedVersion } from '../resolve/locked-versions.ts';
import type { ReleaseAgeExclusion } from '../resolve/release-age-exclusion.ts';
import type { PassedOverPackage } from '../resolve/resolve.ts';
import type { Block, OutputReader, RichText, StatusRow } from './blocks.ts';

import { formatWaivingListNote } from '../lib/dependency-lists.ts';
import { formatCount } from '../lib/format-count.ts';
import { formatNumber } from '../lib/format-number.ts';
import { CRATE_LINKS_FOLDER_PATH } from '../resolve/crate-links.ts';
import { toVersionNoticeLine } from '../resolve/foreign-text.ts';
import { formatReleaseAgeExclusion } from '../resolve/release-age-exclusion.ts';
import { formatRefusedVersions, formatVersionRefusal } from '../resolve/version-refusals.ts';
import { buildAside, buildStatus, buildStatusRow, parseProse, shouldShowDetail } from './blocks.ts';
import { DEPRECATED_VERSION_INSTALLS_TEXT, formatDeprecationLine } from './version-notice-text.ts';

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

// One block for each kind of what a command found, with the lines of each package; none for a kind without a package.
export const listPackageBlocks = <TItem>(params: {
  state: 'attention' | 'broken';
  items: TItem[];
  formatTitle: (packages: string) => string;
  buildLines: (item: TItem) => RichText[];
  note: RichText | null;
}): Block[] =>
{
  if (params.items.length === 0)
  {
    return [];
  }

  const lines = params.items.flatMap(params.buildLines);

  return [
    buildStatus({
      state: params.state,
      title: params.formatTitle(formatCount(params.items.length, 'package', 'packages')),
      lines: params.note === null ? lines : [...lines, params.note],
    }),
  ];
};

export const formatYankedLine = (yanked: YankedVersion): string =>
{
  return `${formatPackageVersionDisplayName(yanked.name, yanked.version)}: ${toVersionNoticeLine(yanked.yank.message)}`;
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
  return listPackageBlocks({
    state: 'attention',
    items: deprecated,
    formatTitle: (packages) => `Deprecated: ${packages}`,
    buildLines: (item) => [formatDeprecatedLine(item)],
    note: buildAside(DEPRECATED_VERSION_INSTALLS_TEXT),
  });
};

const formatUncheckedLine = (unchecked: UncheckedPackage): string =>
{
  return `${formatPackageDisplayName(unchecked.name)}: its document did not load. ${unchecked.error.message}`;
};

export const listUncheckedBlocks = (unchecked: UncheckedPackage[]): Block[] =>
{
  return listPackageBlocks({
    state: 'attention',
    items: unchecked,
    formatTitle: (packages) => `Could not check ${packages} for a yank or the platform checks`,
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
    ...listPackageBlocks({
      state: 'attention',
      items: report.yanks.yanked,
      formatTitle: (packages) => `Yanked, but still locked: ${packages}`,
      buildLines: (yanked) => [formatYankedLine(yanked)],
      note: buildAside('A locked version stays installed, but a new resolution does not take it'),
    }),
    ...listDeprecatedBlocks(report.deprecated),
    ...listUncheckedBlocks(report.yanks.unchecked),
    ...listPackageBlocks({
      state: 'attention',
      items: waived.filter(isWaiverNeeded),
      formatTitle: (packages) => `The project waives the platform check of ${packages}`,
      buildLines: (entry) => [formatWaivedLine(entry)],
      note: null,
    }),
    ...listPackageBlocks({
      state: 'attention',
      items: waived.filter((entry) => !isWaiverNeeded(entry)),
      formatTitle: (packages) => `No longer in need of a waiver: ${packages}`,
      buildLines: (entry) => [formatWaivedLine(entry)],
      note: null,
    }),
    ...listPackageBlocks({
      state: 'attention',
      items: report.passedOver,
      formatTitle: (packages) => `Passed over versions of ${packages}`,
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

export const buildPackagesRow = (result: Pick<InstallResult, 'packages' | 'downloaded'>): StatusRow =>
{
  const lockedPackages = listPackageEntries(result.packages);
  const pathCount = lockedPackages.filter(isPathPackage).length;

  return buildStatusRow({
    state: 'done',
    title: formatCount(lockedPackages.length, 'package', 'packages'),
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
