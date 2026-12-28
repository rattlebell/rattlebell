import { beforeEach, describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageVersion } from '@rattlebell/contract/package-document';

import { rangeSchema } from '@rattlebell/contract/versions';

import '../testing/dependency-command-mocks.ts';

import type { OutdatedResult } from './outdated.ts';

import { getSpecValue } from '../testing/bell-result.ts';
import { listSpecNoticeTexts } from '../testing/command-context.ts';
import { specLockedMacBuild, specLockedRelease } from '../testing/compiler-release.ts';
import {
  buildLockedRegistryPackage,
  buildSpecCommandContext,
  buildSpecLockedHttpWithJson,
  buildSpecLockfile,
  buildSpecManifest,
  buildSpecPinnedManifest,
  publishSpecPackage,
  resetSpecWorld,
  specWorld,
  toSpecName,
} from '../testing/dependency-commands.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import {
  buildSpecAcceptedCheck,
  buildSpecIntegrity,
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  specAcceptedElsewhere,
  specAcceptedElsewhereRefusal,
  specOtherCompiler,
} from '../testing/package-documents.ts';
import { outdatedCommand } from './outdated.ts';
import { updateCommand } from './update.ts';

const runOutdated = (
  positionals: string[],
  run: { isDirect?: boolean; env?: Record<string, string>; } = {},
): Promise<BellResult<OutdatedResult>> =>
{
  return outdatedCommand.run(
    { options: { direct: run.isDirect ?? false }, positionals: positionals },
    buildSpecCommandContext(run.env),
  );
};

const buildSpecVersion = (params: {
  name: string;
  version: string;
  publishedAt?: string;
  state?: PackageVersion['state'];
  isYanked?: boolean;
}): PackageVersion =>
{
  const built = buildSpecPackageVersion({
    name: params.name,
    version: params.version,
    integrity: buildSpecIntegrity(params.name, params.version),
    publishedAt: params.publishedAt ?? '2025-01-01T00:00:00.000Z',
    state: params.state ?? 'published',
  });

  if (params.isYanked !== true)
  {
    return built;
  }

  return { ...built, yank: { message: 'Breaks the parser.', yankedAt: '2025-06-01T00:00:00.000Z' } };
};

const publishSpecVersions = (name: string, versions: PackageVersion[]): void =>
{
  specWorld.documents.push(buildSpecPackageDocumentFromVersions({ name: name, versions: versions }));
};

// json is a direct dependency with a newer major, @acme/file_path an indirect one through http, yaml is on its newest
// version, and local_lib comes from a path.
const setUpMixedProject = (): void =>
{
  publishSpecPackage('json', ['1.0.0', '1.2.0', '2.0.0']);
  publishSpecPackage('http', ['1.0.0'], { dependencies: { '1.0.0': { acme__file_path: '^2.0.0' } } });
  publishSpecPackage('acme__file_path', ['2.0.0', '2.1.0', '3.0.0']);
  publishSpecPackage('yaml', ['1.0.0', '1.1.0']);
  specWorld.manifest = buildSpecManifest({
    json: '^1.0.0',
    http: '^1.0.0',
    yaml: '^1.0.0',
    local_lib: { path: '../lib' },
  });
  specWorld.locals = { [toSpecName('local_lib')]: { manifest: buildSpecManifest({}), path: '../lib' } };
  specWorld.lockfile = buildSpecLockfile({
    acme__file_path: buildLockedRegistryPackage('acme__file_path', '2.0.0'),
    http: buildLockedRegistryPackage('http', '1.0.0', ['acme__file_path']),
    json: buildLockedRegistryPackage('json', '1.0.0'),
    local_lib: { source: 'path', path: '../lib', dependencies: [] },
    yaml: buildLockedRegistryPackage('yaml', '1.1.0'),
  });
};

describe('outdatedCommand', () =>
{
  beforeEach(() =>
  {
    resetSpecWorld();
  });

  it('lists each package with a newer version, direct before indirect, and leaves out the ones on their newest', async () =>
  {
    setUpMixedProject();

    const outdated = getSpecValue(await runOutdated([]));

    expect(outdated.packages).toEqual([
      {
        name: 'json',
        isDirect: true,
        lockedVersion: '1.0.0',
        updateVersion: '1.2.0',
        newestVersion: '2.0.0',
        newestComesOfAgeAt: null,
        newestReleaseAgeWait: null,
        newestOutsideOverride: null,
        newestPlatformCheckState: 'accepted',
        newestPlatformRefusal: null,
        newestCombinationRefusal: null,
      },
      {
        name: 'acme__file_path',
        isDirect: false,
        lockedVersion: '2.0.0',
        updateVersion: '2.1.0',
        newestVersion: '3.0.0',
        newestComesOfAgeAt: null,
        newestReleaseAgeWait: null,
        newestOutsideOverride: null,
        newestPlatformCheckState: 'accepted',
        newestPlatformRefusal: null,
        newestCombinationRefusal: null,
      },
    ]);
    expect(drawSpecResult(outdatedCommand, outdated)).toEqual({
      person: `
  Package           Dependency   Locked   Update   Newest
  json              direct       1.0.0    1.2.0    2.0.0
  @acme/file_path   indirect     2.0.0    2.1.0    3.0.0

  Next   b update
`,
      plain: `Package          Dependency  Locked  Update  Newest
json             direct      1.0.0   1.2.0   2.0.0
@acme/file_path  indirect    2.0.0   2.1.0   3.0.0
`,
    });
  });

  it('writes nothing, also with CI set, and reads each document once', async () =>
  {
    setUpMixedProject();

    getSpecValue(await runOutdated([], { env: { CI: 'true' } }));

    expect(specWorld.writes).toEqual([]);
    expect(specWorld.documentReads.toSorted()).toEqual(['acme__file_path', 'http', 'json', 'yaml']);
  });

  it('says nothing of a toolchain for a Mac the next install would give up, since it writes nothing', async () =>
  {
    publishSpecPackage('json', ['1.0.0']);
    specWorld.manifest = buildSpecPinnedManifest({ json: '^1.0.0' });
    specWorld.lockfile = {
      formatVersion: 3,
      toolchain: { ...specLockedRelease, compiler: specOtherCompiler },
      macToolchain: { ...specLockedMacBuild, compiler: { ...specOtherCompiler, target: 'aarch64-darwin' } },
      packages: { [toSpecName('json')]: buildLockedRegistryPackage('json', '1.0.0') },
    };

    getSpecValue(await runOutdated([]));

    expect(listSpecNoticeTexts(specWorld.events)).toEqual([]);
    expect(specWorld.writes).toEqual([]);
  });

  it('names in the Update column what bell update locks on the same project', async () =>
  {
    setUpMixedProject();

    const outdated = getSpecValue(await runOutdated([]));
    const updated = await updateCommand.run({ options: {}, positionals: [] }, buildSpecCommandContext());
    const updatedPackages = specWorld.savedLockfiles[0]?.packages ?? {};

    expect(updated.success).toBe(true);

    for (const outdatedPackage of outdated.packages)
    {
      const updatedEntry = updatedPackages[outdatedPackage.name];

      expect(updatedEntry?.source === 'registry' ? updatedEntry.version : null).toBe(outdatedPackage.updateVersion);
    }
  });

  it('lists only the named packages and resolves with only those released', async () =>
  {
    setUpMixedProject();

    const outdated = getSpecValue(await runOutdated(['@acme/file_path']));

    expect(outdated.packages.map((outdatedPackage) => outdatedPackage.name)).toEqual(['acme__file_path']);
  });

  it('answers not-found with the usage of bell outdated for a name the lockfile does not lock from the registry', async () =>
  {
    setUpMixedProject();

    const outdated = await runOutdated(['local_lib']);

    expect(outdated).toMatchObject({ success: false, error: { code: 'not-found' } });
    expect(outdated.success ? null : outdated.error.fix).toContain('bell outdated [--direct] [<name>...]');
  });

  it('lists with --direct the direct dependencies alone, each as it stands without the flag', async () =>
  {
    setUpMixedProject();

    const all = getSpecValue(await runOutdated([]));
    const direct = getSpecValue(await runOutdated([], { isDirect: true }));

    expect(direct.packages.map((outdatedPackage) => outdatedPackage.name)).toEqual(['json']);
    expect(direct.packages).toEqual(all.packages.filter((outdatedPackage) => outdatedPackage.isDirect));
  });

  it.each([
    { list: 'unsafeDependencies', range: '^1.0.0' },
    { list: 'failedProofDependencies', range: '1.0.0' },
  ])('counts a package of $list as direct under --direct', async (example) =>
  {
    publishSpecPackage('json', ['1.0.0', '2.0.0']);
    specWorld.manifest = buildSpecManifest({}, { [example.list]: { json: example.range } });
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.0.0') });

    const direct = getSpecValue(await runOutdated([], { isDirect: true }));

    expect(direct.packages).toMatchObject([{ name: 'json', isDirect: true }]);
  });

  it('narrows the direct dependencies to the names a call gives beside --direct', async () =>
  {
    setUpMixedProject();

    const named = getSpecValue(await runOutdated(['json'], { isDirect: true }));
    const namedOnNewest = getSpecValue(await runOutdated(['yaml'], { isDirect: true }));

    expect(named.packages.map((outdatedPackage) => outdatedPackage.name)).toEqual(['json']);
    expect(namedOnNewest.packages).toEqual([]);
  });

  it('refuses an indirect name beside --direct as not-found before it asks the registry, also one on its newest version', async () =>
  {
    setUpMixedProject();
    specWorld.lockfile = buildSpecLockfile({
      ...specWorld.lockfile?.packages,
      acme__file_path: buildLockedRegistryPackage('acme__file_path', '3.0.0'),
    });

    const outdated = await runOutdated(['json', '@acme/file_path'], { isDirect: true });

    expect(outdated).toEqual({
      success: false,
      error: {
        code: 'not-found',
        message:
          'rattlebell.lock locks no direct dependency @acme/file_path from the registry; the direct dependencies it locks from the registry are: http, json, yaml.',
        fix:
          'Run `bell outdated [--direct] [<name>...]` again with only names of the direct dependencies rattlebell.lock locks from the registry: http, json, yaml.',
      },
    });
    expect(specWorld.documentReads).toEqual([]);
  });

  it('names only direct packages in the refusal of an unlocked name beside --direct', async () =>
  {
    setUpMixedProject();

    const outdated = await runOutdated(['jsno', '@acme/file_path'], { isDirect: true });

    expect(outdated).toEqual({
      success: false,
      error: {
        code: 'not-found',
        message:
          'rattlebell.lock locks no direct dependency jsno, @acme/file_path from the registry; the direct dependencies it locks from the registry are: http, json, yaml.',
        fix:
          'Run `bell outdated [--direct] [<name>...]` again with only names of the direct dependencies rattlebell.lock locks from the registry: http, json, yaml.',
      },
    });
  });

  it('answers not-installed for a project without a lockfile, naming the same command to run again', async () =>
  {
    publishSpecPackage('json', ['1.0.0']);
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });

    const outdated = await runOutdated(['json']);

    expect(outdated).toMatchObject({ success: false, error: { code: 'not-installed' } });
    expect(outdated.success ? null : outdated.error.fix).toContain('bell outdated json');
    expect(specWorld.writes).toEqual([]);

    const direct = await runOutdated(['json'], { isDirect: true });

    expect(direct.success ? null : direct.error.fix).toContain('bell outdated --direct json');
  });

  it('names as newest only a version that is published and not yanked', async () =>
  {
    publishSpecVersions('json', [
      buildSpecVersion({ name: 'json', version: '1.0.0' }),
      buildSpecVersion({ name: 'json', version: '1.2.0' }),
      buildSpecVersion({ name: 'json', version: '2.0.0', isYanked: true }),
      buildSpecVersion({ name: 'json', version: '3.0.0', state: 'unpublished' }),
    ]);
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.0.0') });

    const outdated = getSpecValue(await runOutdated([]));

    expect(outdated.packages.map((outdatedPackage) => outdatedPackage.newestVersion)).toEqual(['1.2.0']);
  });

  it('lists a package locked at a yanked version above the newest, with the version bell update moves it to', async () =>
  {
    publishSpecVersions('json', [
      buildSpecVersion({ name: 'json', version: '1.0.0' }),
      buildSpecVersion({ name: 'json', version: '1.2.0', isYanked: true }),
    ]);
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.2.0') });

    const outdated = getSpecValue(await runOutdated([]));

    expect(outdated.packages).toMatchObject([{
      lockedVersion: '1.2.0',
      updateVersion: '1.0.0',
      newestVersion: '1.0.0',
    }]);
  });

  it('lists no package that is on its newest version', async () =>
  {
    publishSpecPackage('json', ['1.0.0', '1.2.0']);
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.2.0') });

    const outdated = getSpecValue(await runOutdated([]));

    expect(outdated.packages).toEqual([]);
    expect(drawSpecResult(outdatedCommand, outdated)).toEqual({
      person: '\n  ✓ Every listed package is on its newest version\n',
      plain: 'Every listed package is on its newest version\n',
    });
  });

  it('marks a newest version younger than the minimum release age with the time it comes of age', async () =>
  {
    publishSpecVersions('json', [
      buildSpecVersion({ name: 'json', version: '1.0.0' }),
      buildSpecVersion({ name: 'json', version: '1.1.0', publishedAt: '2025-12-31T10:00:00.000Z' }),
    ]);
    specWorld.manifest = { ...buildSpecManifest({ json: '^1.0.0' }), minimumReleaseAgeHours: 48 };
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.0.0') });

    const outdated = getSpecValue(await runOutdated([]));

    expect(outdated.packages).toMatchObject([
      {
        updateVersion: '1.0.0',
        newestVersion: '1.1.0',
        newestComesOfAgeAt: '2026-01-02T10:00:00.000Z',
        newestReleaseAgeWait: { comesOfAgeAt: '2026-01-02T10:00:00.000Z' },
      },
    ]);
    // No update moves it, so none follows.
    expect(drawSpecResult(outdatedCommand, outdated).person).toBe(`
  Package   Dependency   Locked   Update   Newest
  json      direct       1.0.0    1.0.0    1.1.0 (proved, but younger than the minimum release age
                                           until 2026-01-02T10:00:00.000Z, in 34 hours)
`);
    expect(drawSpecResult(outdatedCommand, outdated).plain.trimEnd()).toBe(
      [
        'Package  Dependency  Locked  Update  Newest',
        'json     direct      1.0.0   1.0.0   1.1.0 (proved, but younger than the minimum release age until 2026-01-02T10:00:00.000Z, in 34 hours)',
      ].join('\n'),
    );
  });

  it('marks a newest version the platform has not accepted with its state, one nobody asked a check of too, takes the accepted one in the Update column, and counts unsafeDependencies as direct', async () =>
  {
    publishSpecPackage('json', ['1.0.0', '1.1.0', '1.2.0'], {
      platforms: { '1.0.0': 'accepted', '1.1.0': 'accepted', '1.2.0': 'pending' },
    });
    publishSpecPackage('yaml', ['1.0.0', '1.1.0'], { platforms: { '1.0.0': 'refused', '1.1.0': 'accepted' } });
    publishSpecPackage('toml', ['1.0.0', '1.1.0'], {
      platforms: { '1.0.0': 'not-checked', '1.1.0': 'not-checked' },
    });
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' }, {
      unsafeDependencies: { yaml: '^1.0.0', toml: '^1.0.0' },
    });
    specWorld.lockfile = buildSpecLockfile({
      json: buildLockedRegistryPackage('json', '1.0.0'),
      yaml: buildLockedRegistryPackage('yaml', '1.0.0'),
      toml: buildLockedRegistryPackage('toml', '1.0.0'),
    });

    const outdated = getSpecValue(await runOutdated([]));

    expect(outdated.packages).toMatchObject([
      { name: 'json', isDirect: true, updateVersion: '1.1.0', newestPlatformCheckState: 'pending' },
      {
        name: 'toml',
        isDirect: true,
        updateVersion: '1.1.0',
        newestVersion: '1.1.0',
        newestPlatformCheckState: 'not-checked',
      },
      { name: 'yaml', isDirect: true, updateVersion: '1.1.0', newestPlatformCheckState: 'accepted' },
    ]);
    expect(drawSpecResult(outdatedCommand, outdated).plain.trimEnd()).toBe(
      [
        'Package  Dependency  Locked  Update  Newest',
        'json     direct      1.0.0   1.1.0   1.2.0 (its check at the platform still runs)',
        'toml     direct      1.0.0   1.1.0   1.1.0 (the platform has not checked it, and checks it only when somebody asks)',
        'yaml     direct      1.0.0   1.1.0   1.1.0',
      ].join('\n'),
    );
  });

  it('marks a newest version proved with another compiler than the pinned one with both, also of a waived package', async () =>
  {
    const platforms = { '1.1.0': specAcceptedElsewhere };

    publishSpecPackage('json', ['1.0.0', '1.1.0'], { platforms: platforms });
    publishSpecPackage('yaml', ['1.0.0', '1.1.0'], { platforms: platforms });
    specWorld.manifest = buildSpecPinnedManifest({ json: '^1.0.0' }, { unsafeDependencies: { yaml: '^1.0.0' } });
    specWorld.lockfile = buildSpecLockfile({
      json: buildLockedRegistryPackage('json', '1.0.0'),
      yaml: buildLockedRegistryPackage('yaml', '1.0.0'),
    });

    const outdated = getSpecValue(await runOutdated([]));
    const marked = {
      updateVersion: '1.0.0',
      newestPlatformCheckState: 'accepted-elsewhere',
      newestPlatformRefusal: specAcceptedElsewhereRefusal,
    };

    expect(outdated.packages).toMatchObject([{ name: 'json', ...marked }, { name: 'yaml', ...marked }]);
    expect(drawSpecResult(outdatedCommand, outdated).plain.trimEnd()).toBe(
      [
        'Package  Dependency  Locked  Update  Newest',
        'json     direct      1.0.0   1.0.0   1.1.0 (proved with Rattle Foundation 0.1.0-preview.2, this project uses Rattle Foundation 0.1.0-preview.3)',
        'yaml     direct      1.0.0   1.0.0   1.1.0 (proved with Rattle Foundation 0.1.0-preview.2, this project uses Rattle Foundation 0.1.0-preview.3)',
      ].join('\n'),
    );
  });

  it('marks a newest version no accepted combination lets in with the package that holds it back, and one with unlisted combinations as such', async () =>
  {
    publishSpecPackage('http', ['1.0.0', '1.1.0'], {
      dependencies: { '1.0.0': { json: '^1.0.0' }, '1.1.0': { json: '^1.0.0' } },
      platforms: {
        '1.0.0': [buildSpecAcceptedCheck([{ json: '1.0.0' }])],
        '1.1.0': [buildSpecAcceptedCheck([])],
      },
    });
    publishSpecPackage('json', ['1.0.0', '1.1.0']);
    specWorld.manifest = buildSpecManifest({ http: '^1.0.0' });
    specWorld.lockfile = buildSpecLockedHttpWithJson('1.0.0');

    const outdated = getSpecValue(await runOutdated([]));

    expect(outdated.packages).toMatchObject([
      {
        name: 'http',
        updateVersion: '1.0.0',
        newestVersion: '1.1.0',
        newestPlatformCheckState: 'accepted',
        newestCombinationRefusal: { kind: 'combinations-unlisted' },
      },
      {
        name: 'json',
        updateVersion: '1.0.0',
        newestVersion: '1.1.0',
        newestPlatformCheckState: 'accepted',
        newestCombinationRefusal: {
          kind: 'combination-missing',
          holder: { name: 'http', version: '1.0.0' },
          acceptedWith: [{ json: '1.0.0' }],
        },
      },
    ]);
    expect(drawSpecResult(outdatedCommand, outdated).plain.trimEnd()).toBe(
      [
        'Package  Dependency  Locked  Update  Newest',
        'http     direct      1.0.0   1.0.0   1.1.0 (accepted at the platform, but its registry does not list with which dependencies)',
        'json     indirect    1.0.0   1.0.0   1.1.0 (the platform accepted http 1.0.0 only with json 1.0.0)',
      ].join('\n'),
    );
  });

  it('marks no newest version of a package the minimum release age excludes', async () =>
  {
    publishSpecVersions('json', [
      buildSpecVersion({ name: 'json', version: '1.0.0' }),
      buildSpecVersion({ name: 'json', version: '1.1.0', publishedAt: '2025-12-31T10:00:00.000Z' }),
    ]);
    specWorld.manifest = {
      ...buildSpecManifest({ json: '^1.0.0' }),
      minimumReleaseAgeHours: 48,
      minimumReleaseAgeExclude: [toSpecName('json')],
    };
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.0.0') });

    const outdated = getSpecValue(await runOutdated([]));

    expect(outdated.packages).toMatchObject([{ updateVersion: '1.1.0', newestComesOfAgeAt: null }]);
  });

  it('marks a newest version outside the override of rattlebell.json with that range', async () =>
  {
    publishSpecPackage('json', ['1.0.0', '1.0.1', '1.2.0', '2.0.0']);
    specWorld.manifest = {
      ...buildSpecManifest({ json: '^1.0.0' }),
      overrides: { [toSpecName('json')]: rangeSchema.parse('~1.0.0') },
    };
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.0.0') });

    const outdated = getSpecValue(await runOutdated([]));

    expect(outdated.packages).toMatchObject([
      { updateVersion: '1.0.1', newestVersion: '2.0.0', newestOutsideOverride: '~1.0.0' },
    ]);
    expect(drawSpecResult(outdatedCommand, outdated).plain.trimEnd()).toBe(
      [
        'Package  Dependency  Locked  Update  Newest',
        'json     direct      1.0.0   1.0.1   2.0.0, outside the override ~1.0.0 of rattlebell.json',
      ].join('\n'),
    );
  });

  it('shows a package the update would drop from rattlebell.lock as removed', async () =>
  {
    publishSpecPackage('http', ['1.0.0', '1.1.0'], { dependencies: { '1.0.0': { yaml: '^0.3.0' }, '1.1.0': {} } });
    publishSpecPackage('yaml', ['0.3.0', '0.4.0']);
    specWorld.manifest = buildSpecManifest({ http: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({
      http: buildLockedRegistryPackage('http', '1.0.0', ['yaml']),
      yaml: buildLockedRegistryPackage('yaml', '0.3.0'),
    });

    const outdated = getSpecValue(await runOutdated([]));

    expect(outdated.packages).toMatchObject([
      { name: 'http', updateVersion: '1.1.0' },
      { name: 'yaml', isDirect: false, updateVersion: null, newestVersion: '0.4.0' },
    ]);
    expect(drawSpecResult(outdatedCommand, outdated).plain.trimEnd()).toBe(
      [
        'Package  Dependency  Locked  Update   Newest',
        'http     direct      1.0.0   1.1.0    1.1.0',
        'yaml     indirect    0.3.0   removed  0.4.0',
      ].join('\n'),
    );
  });

  it('passes on a resolution that fails', async () =>
  {
    setUpMixedProject();
    specWorld.manifest = buildSpecManifest({ json: '^3.0.0' });

    const outdated = await runOutdated(['json']);

    expect(outdated).toMatchObject({ success: false, error: { code: 'version-unsatisfied' } });
    expect(specWorld.writes).toEqual([]);
  });
});
