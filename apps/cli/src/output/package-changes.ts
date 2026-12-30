import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { compareVersions } from '@rattlebell/contract/versions';

import type { PackageChange } from '../lib/locked-packages.ts';
import type { Block } from './blocks.ts';

import { formatNumber } from '../lib/format-number.ts';
import { buildStatusRow } from './blocks.ts';
import { buildLockfileRow, formatLockfileState } from './install-report.ts';

// How a line of text starts that is about a package on its way from one version to another.
export const formatPackageMove = (params: {
  name: PackageName;
  from: Version;
  to: Version;
}): string =>
{
  return `${formatPackageVersionDisplayName(params.name, params.from)} → ${params.to}`;
};

const formatPackageChange = (change: PackageChange, isDryRun: boolean): string =>
{
  switch (change.kind)
  {
    case 'moved':
    {
      const olderText = compareVersions(change.tookVersion, change.leftVersion) < 0 ? ', an older version' : '';

      return `${change.leftVersion} → ${change.tookVersion}${olderText}`;
    }
    case 'added':
      return `${isDryRun ? 'would add' : 'added'} ${change.tookVersion}, a new dependency`;
    case 'removed':
      return `${isDryRun ? 'would remove' : 'removed'} ${change.leftVersion}, which no package needs any more`;
  }
};

export const buildChangeTable = (changes: PackageChange[], isDryRun = false): Block =>
{
  const rows = changes.map((change) => [formatPackageDisplayName(change.name), formatPackageChange(change, isDryRun)]);

  return { kind: 'table', header: null, rows: rows };
};

// What a command that moves locked packages starts its result with.
export const listChangeBlocks = (changes: PackageChange[], lockfileChanged: boolean, isDryRun = false): Block[] =>
{
  const changesText = changes.length === 0
    ? isDryRun ? 'none would move' : 'none moved'
    : `${formatNumber(changes.length)} ${isDryRun ? 'would change' : 'changed'}`;
  const summary: Block = {
    kind: 'status',
    rows: [
      buildStatusRow({ state: 'done', title: 'Packages', detail: changesText }),
      buildLockfileRow(isDryRun && lockfileChanged ? 'would change' : formatLockfileState(lockfileChanged)),
    ],
    body: [],
  };

  return changes.length === 0 ? [summary] : [summary, buildChangeTable(changes, isDryRun)];
};
