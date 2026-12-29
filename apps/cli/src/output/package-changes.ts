import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { compareVersions } from '@rattlebell/contract/versions';

import type { PackageChange } from '../lib/locked-packages.ts';
import type { Block } from './blocks.ts';

import { formatNumber } from '../lib/format-number.ts';
import { buildStatusRow } from './blocks.ts';
import { buildLockfileRow, formatLockfileState } from './install-report.ts';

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
