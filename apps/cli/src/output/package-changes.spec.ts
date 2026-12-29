import { describe, expect, it } from 'vitest';

import type { PackageChange } from '../lib/locked-packages.ts';

import { toSpecName, toSpecVersion } from '../testing/dependency-commands.ts';
import { buildChangeTable, formatPackageChange } from './package-changes.ts';

const buildMove = (leftVersion: string, tookVersion: string): PackageChange =>
{
  return {
    kind: 'moved',
    name: toSpecName('acme__file_path'),
    leftVersion: toSpecVersion(leftVersion),
    tookVersion: toSpecVersion(tookVersion),
  };
};

describe('formatPackageChange', () =>
{
  it.each<{ change: PackageChange; text: string; }>([
    { change: buildMove('1.9.0', '1.10.0'), text: '1.9.0 → 1.10.0' },
    { change: buildMove('1.10.0', '1.9.0'), text: '1.10.0 → 1.9.0, an older version' },
    { change: buildMove('1.0.0', '1.0.0-rc.1'), text: '1.0.0 → 1.0.0-rc.1, an older version' },
    {
      change: { kind: 'added', name: toSpecName('json'), tookVersion: toSpecVersion('1.0.0') },
      text: 'added 1.0.0, a new dependency',
    },
    {
      change: { kind: 'removed', name: toSpecName('json'), leftVersion: toSpecVersion('1.0.0') },
      text: 'removed 1.0.0, which no package needs any more',
    },
  ])('writes "$text"', ({ change, text }) =>
  {
    expect(formatPackageChange(change)).toBe(text);
  });
});

describe('buildChangeTable', () =>
{
  it('gives each change a row under the name a person writes', () =>
  {
    expect(buildChangeTable([buildMove('1.0.0', '1.1.0')])).toEqual({
      kind: 'table',
      header: null,
      rows: [['@acme/file_path', '1.0.0 → 1.1.0']],
    });
  });
});
