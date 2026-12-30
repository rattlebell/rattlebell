import { describe, expect, it } from 'vitest';

import type { PackageChange } from '../lib/locked-packages.ts';

import { toSpecName, toSpecVersion } from '../testing/dependency-commands.ts';
import { drawSpecPlain } from '../testing/drawn-output.ts';
import { buildChangeTable, formatPackageMove, listChangeBlocks } from './package-changes.ts';

const buildMove = (leftVersion: string, tookVersion: string): PackageChange =>
{
  return {
    kind: 'moved',
    name: toSpecName('acme__file_path'),
    leftVersion: toSpecVersion(leftVersion),
    tookVersion: toSpecVersion(tookVersion),
  };
};

describe('formatPackageMove', () =>
{
  it('names the package as a person writes it, then both versions', () =>
  {
    expect(formatPackageMove({
      name: toSpecName('acme__file_path'),
      from: toSpecVersion('1.0.0'),
      to: toSpecVersion('1.1.0'),
    })).toBe('@acme/file_path 1.0.0 → 1.1.0');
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
    expect(buildChangeTable([change])).toMatchObject({ rows: [[expect.any(String), text]] });
  });
});

describe('listChangeBlocks', () =>
{
  it.each<{ title: string; changes: PackageChange[]; lockfileChanged: boolean; plain: string; }>([
    {
      title: 'the count of the changes before their table',
      changes: [buildMove('1.0.0', '1.1.0')],
      lockfileChanged: true,
      plain: 'Packages  1 changed\nLockfile  written\n@acme/file_path  1.0.0 → 1.1.0\n',
    },
    {
      title: 'no table where nothing moved, also with a lockfile that changed',
      changes: [],
      lockfileChanged: true,
      plain: 'Packages  none moved\nLockfile  written\n',
    },
  ])('shows $title', ({ changes, lockfileChanged, plain }) =>
  {
    expect(drawSpecPlain(() => listChangeBlocks(changes, lockfileChanged))).toBe(plain);
  });
});
