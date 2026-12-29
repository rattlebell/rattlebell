import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { compareVersions } from '@rattlebell/contract/versions';

import type { PackageChange } from '../lib/locked-packages.ts';
import type { Block } from './blocks.ts';

export const formatPackageChange = (change: PackageChange): string =>
{
  switch (change.kind)
  {
    case 'moved':
    {
      const olderText = compareVersions(change.tookVersion, change.leftVersion) < 0 ? ', an older version' : '';

      return `${change.leftVersion} → ${change.tookVersion}${olderText}`;
    }
    case 'added':
      return `added ${change.tookVersion}, a new dependency`;
    case 'removed':
      return `removed ${change.leftVersion}, which no package needs any more`;
  }
};

export const buildChangeTable = (changes: PackageChange[]): Block =>
{
  const rows = changes.map((change) => [formatPackageDisplayName(change.name), formatPackageChange(change)]);

  return { kind: 'table', header: null, rows: rows };
};
