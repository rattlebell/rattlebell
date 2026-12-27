import { describe, expect, it } from 'vitest';

import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { Integrity } from '@rattlebell/contract/versions';

import { lockfileFormat2Schema } from '@rattlebell/contract/lockfile';
import { integritySchema, versionSchema } from '@rattlebell/contract/versions';

import type { LinkedFolder } from '../lib/links.ts';

import { buildSpecRegistryEntry, SPEC_INTEGRITY } from '../testing/project-crates.ts';
import { findInstallFault } from './installed-packages.ts';

const otherIntegrity = integritySchema.parse(`sha256-${'B'.repeat(42)}A=`);

const buildPathEntry = (path: string): Record<string, unknown> =>
{
  return { source: 'path', path: path, dependencies: [] };
};

const buildLockfile = (packages: Record<string, unknown>): LockfileFormat2 =>
{
  return lockfileFormat2Schema.parse({ formatVersion: 2, packages: packages });
};

const buildStoredFolder = (version: string, integrity: Integrity | null = SPEC_INTEGRITY): LinkedFolder =>
{
  return {
    path: `../../store/geometry/${version}`,
    stored: { version: versionSchema.parse(version), integrity: integrity },
  };
};

const buildPathFolder = (path: string): LinkedFolder =>
{
  return { path: path, stored: null };
};

const findFaultMessage = (
  packages: Record<string, unknown>,
  linkedFolders: Record<string, LinkedFolder>,
): string | null =>
{
  const fault = findInstallFault({
    projectFolderPath: '/work/app',
    lockfile: buildLockfile(packages),
    linkedFolders: new Map(Object.entries(linkedFolders)),
    rerunCommandLine: 'bell build',
  });

  return fault?.message ?? null;
};

describe('findInstallFault', () =>
{
  it('finds none where each link leads to the locked source', () =>
  {
    const message = findFaultMessage(
      { geometry: buildSpecRegistryEntry([], '1.2.0'), shapes: buildPathEntry('../shapes') },
      { geometry: buildStoredFolder('1.2.0'), shapes: buildPathFolder('../shapes') },
    );

    expect(message).toBeNull();
  });

  it('names the package, both versions, and the install in the folder of the project', () =>
  {
    const fault = findInstallFault({
      projectFolderPath: '/work/app',
      lockfile: buildLockfile({ acme__geometry: buildSpecRegistryEntry([], '1.2.0') }),
      linkedFolders: new Map([['acme__geometry', buildStoredFolder('1.0.0')]]),
      rerunCommandLine: 'bell build --release',
    });

    expect(fault).toEqual({
      code: 'not-installed',
      message: 'rattlebell.lock locks packages the project does not hold: @acme/geometry 1.2.0 (installed: 1.0.0).',
      fix: 'Run `bell install` in /work/app, then run `bell build --release` again.',
    });
  });

  it.each([
    {
      title: 'a package that moved from a path to the registry',
      locked: buildSpecRegistryEntry([], '1.2.0'),
      linked: buildPathFolder('../geometry'),
      text: 'geometry 1.2.0 (installed: path ../geometry)',
    },
    {
      title: 'a package that moved from the registry to a path',
      locked: buildPathEntry('../geometry'),
      linked: buildStoredFolder('1.2.0'),
      text: 'geometry path ../geometry (installed: 1.2.0)',
    },
    {
      title: 'a path dependency whose folder moved',
      locked: buildPathEntry('../geometry'),
      linked: buildPathFolder('vendor/geometry'),
      text: 'geometry path ../geometry (installed: path vendor/geometry)',
    },
    {
      title: 'the locked version from another archive',
      locked: buildSpecRegistryEntry([], '1.2.0'),
      linked: buildStoredFolder('1.2.0', otherIntegrity),
      text: 'geometry 1.2.0 (installed: 1.2.0 without the locked integrity)',
    },
    {
      title: 'the locked version in a folder that names no integrity',
      locked: buildSpecRegistryEntry([], '1.2.0'),
      linked: buildStoredFolder('1.2.0', null),
      text: 'geometry 1.2.0 (installed: 1.2.0 without the locked integrity)',
    },
  ])('names $title', (testCase) =>
  {
    expect(findFaultMessage({ geometry: testCase.locked }, { geometry: testCase.linked })).toBe(
      `rattlebell.lock locks packages the project does not hold: ${testCase.text}.`,
    );
  });

  it('names a package without a link beside one of another version', () =>
  {
    const message = findFaultMessage(
      { units: buildSpecRegistryEntry([], '2.0.0'), geometry: buildSpecRegistryEntry([], '1.2.0') },
      { geometry: buildStoredFolder('1.0.0') },
    );

    expect(message).toBe(
      'rattlebell.lock locks packages the project does not hold: geometry 1.2.0 (installed: 1.0.0), units 2.0.0 (not installed).',
    );
  });

  it('lists five packages and counts the rest', () =>
  {
    const names = ['a1', 'b1', 'c1', 'd1', 'e1', 'f1', 'g1'];
    const message = findFaultMessage(
      Object.fromEntries(names.map((name) => [name, buildSpecRegistryEntry([], '1.0.0')])),
      {},
    );

    expect(message).toContain(': a1 1.0.0 (not installed), ');
    expect(message).toContain('e1 1.0.0 (not installed), and 2 more.');
    expect(message).not.toContain('f1');
  });

  it('takes a path dependency by its path also where its folder reads as one of a store', () =>
  {
    const folder = buildStoredFolder('1.2.0');

    expect(findFaultMessage({ geometry: buildPathEntry(folder.path) }, { geometry: folder })).toBeNull();
  });
});
