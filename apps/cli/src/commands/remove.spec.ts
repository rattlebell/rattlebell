import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { VersionYank } from '@rattlebell/contract/package-document';

import type { RemoveResult } from './remove.ts';

import '../testing/dependency-command-mocks.ts';

import { getSpecValue } from '../testing/bell-result.ts';
import {
  buildLockedRegistryPackage,
  buildSpecCommandContext,
  buildSpecLockfile,
  buildSpecManifest,
  emptyCrateLinkChanges,
  emptyLockedPlatformReport,
  emptyLockfileYankReport,
  getSpecStoreFolderPath,
  publishSpecPackage,
  resetSpecWorld,
  specWorld,
  toSpecName,
} from '../testing/dependency-commands.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { removeCommand } from './remove.ts';

vi.mock('../resolve/resolve.ts', async () =>
{
  const kit = await import('../testing/dependency-commands.ts');

  return kit.fakeResolveModule;
});

const runRemove = (positionals: string[]): Promise<BellResult<RemoveResult>> =>
{
  return removeCommand.run({ options: {}, positionals: positionals }, buildSpecCommandContext());
};

describe('removeCommand', () =>
{
  beforeEach(() =>
  {
    resetSpecWorld();
    publishSpecPackage('json', ['1.2.0']);
    publishSpecPackage('acme__file_path', ['2.1.0']);
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0', acme__file_path: '^2.0.0' });
    specWorld.lockfile = buildSpecLockfile({
      json: buildLockedRegistryPackage('json', '1.2.0'),
      acme__file_path: buildLockedRegistryPackage('acme__file_path', '2.1.0'),
    });
  });

  it('deletes the entry from rattlebell.json, and the lockfile and the links lose it', async () =>
  {
    const removed = await runRemove(['@acme/file_path']);

    expect(removed).toEqual({
      success: true,
      value: {
        removed: ['acme__file_path'],
        install: {
          packages: { json: buildLockedRegistryPackage('json', '1.2.0') },
          lockfileChanged: true,
          downloaded: ['json'],
          links: emptyCrateLinkChanges,
          yanks: emptyLockfileYankReport,
          platform: emptyLockedPlatformReport,
          passedOver: [],
          releaseAgeExclusion: null,
        },
      },
    });
    expect(specWorld.savedManifests).toEqual([buildSpecManifest({ json: '^1.0.0' })]);
    expect(specWorld.savedLockfiles).toEqual([
      buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.2.0') }),
    ]);
    expect(specWorld.savedLinks).toEqual([{ json: getSpecStoreFolderPath('json', '1.2.0') }]);
  });

  it('reports a locked yanked version that stays in its result and to its reader', async () =>
  {
    const jsonYank: VersionYank = { message: 'Corrupts the cache on Windows.', yankedAt: '2026-12-01T00:00:00.000Z' };

    resetSpecWorld();
    publishSpecPackage('json', ['1.2.0'], { yanks: { '1.2.0': jsonYank } });
    publishSpecPackage('acme__file_path', ['2.1.0']);
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0', acme__file_path: '^2.0.0' });
    specWorld.lockfile = buildSpecLockfile({
      json: buildLockedRegistryPackage('json', '1.2.0'),
      acme__file_path: buildLockedRegistryPackage('acme__file_path', '2.1.0'),
    });

    const removed = await runRemove(['@acme/file_path']);

    expect(removed).toMatchObject({
      success: true,
      value: {
        removed: ['acme__file_path'],
        install: { yanks: { yanked: [{ name: 'json', version: '1.2.0', yank: jsonYank }], unchecked: [] } },
      },
    });
    expect(drawSpecResult(removeCommand, getSpecValue(removed)).person).toContain(`
  ▲ Yanked, but still locked: 1 package
    json 1.2.0: Corrupts the cache on Windows.
`);
  });

  it.each([
    { list: 'unsafeDependencies', range: '^2.0.0' },
    { list: 'failedProofDependencies', range: '2.1.0' },
  ])('removes a package of $list from that list', async (example) =>
  {
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' }, { [example.list]: { acme__file_path: example.range } });

    const removed = await runRemove(['acme__file_path']);

    expect(removed).toMatchObject({ success: true, value: { removed: ['acme__file_path'] } });
    expect(specWorld.savedManifests).toEqual([buildSpecManifest({ json: '^1.0.0' })]);
    expect(specWorld.savedLockfiles).toEqual([
      buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.2.0') }),
    ]);
  });

  it('leaves rattlebell.json as it is when the name is taken out by hand while it resolves', async () =>
  {
    specWorld.editDuringDocumentRead = () =>
    {
      specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
    };

    const removed = await runRemove(['acme__file_path']);

    expect(removed).toMatchObject({ success: true, value: { removed: ['acme__file_path'] } });
    expect(specWorld.savedManifests).toEqual([]);
    expect(specWorld.savedLockfiles).toEqual([
      buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.2.0') }),
    ]);
  });

  it('shows each package it removed, then its install', async () =>
  {
    const removed = getSpecValue(await runRemove(['json', '@acme/file_path']));

    expect(drawSpecResult(removeCommand, removed)).toEqual({
      person: `
  ✓ Removed json
  ✓ Removed @acme/file_path

  ✓ 0 packages
  ✓ Lockfile   written
`,
      plain: `Removed json
Removed @acme/file_path
0 packages
Lockfile    written
`,
    });
  });

  it('shows the links it removed in the plain form, also of a project whose last dependency went', async () =>
  {
    specWorld.linkChanges = { added: [], replaced: [], removed: [toSpecName('json'), toSpecName('acme__file_path')] };

    const removed = getSpecValue(await runRemove(['json', '@acme/file_path']));

    expect(drawSpecResult(removeCommand, removed).plain).toContain('Links       2 removed in .rattlebell/crates\n');
  });

  it('answers invalid-request without a name', async () =>
  {
    const removed = await runRemove([]);

    expect(removed).toMatchObject({ success: false, error: { code: 'invalid-request' } });
    expect(specWorld.writes).toEqual([]);
  });

  it('answers not-found naming an absent name and the dependencies held, and writes nothing', async () =>
  {
    const removed = await runRemove(['json', 'yaml']);

    expect(removed).toMatchObject({ success: false, error: { code: 'not-found' } });
    expect(removed.success ? null : removed.error.message).toContain('yaml');
    expect(removed.success ? null : removed.error.message).toContain('@acme/file_path');
    expect(specWorld.writes).toEqual([]);
  });
});
