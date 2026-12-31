import { beforeEach, describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageVersion } from '@rattlebell/contract/package-document';

import {
  buildSpecAcceptedCheck,
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  buildSpecVersionAdvisory,
  specAcceptedElsewhere,
  specDeprecation,
  specOtherCompiler,
} from '@rattlebell/contract/package-document.fixtures';
import { rangeSchema } from '@rattlebell/contract/versions';
import { specAcceptedElsewhereRefusal } from '@rattlebell/resolver/version-refusals.fixtures';

import '../testing/dependency-command-mocks.ts';

import type { OutdatedResult } from './outdated.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { listSpecNoticeTexts } from '../testing/command-context.ts';
import { specLockedMacBuild, specLockedRelease } from '../testing/compiler-release.ts';
import {
  buildLockedRegistryPackage,
  buildSpecCommandContext,
  buildSpecLockedHttpWithJson,
  buildSpecLockfile,
  buildSpecManifest,
  buildSpecOfflineCommandContext,
  buildSpecPinnedManifest,
  publishSpecAgedPackage,
  publishSpecPackage,
  resetSpecWorld,
  specWorld,
  toSpecName,
} from '../testing/dependency-commands.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { buildSpecIntegrity } from '../testing/package-documents.ts';
import { runSpecUpdate } from '../testing/project-updates.ts';
import { outdatedCommand } from './outdated.ts';

const runOutdated = (positionals: string[], env: Record<string, string> = {}): Promise<BellResult<OutdatedResult>> =>
{
  return outdatedCommand.run({ options: {}, positionals: positionals }, buildSpecCommandContext(env));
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
        newestOutsideRange: '^1.0.0',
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
  });

  it('counts the indirect packages for a person, lists them with --verbose, and always lists them in the plain form', async () =>
  {
    setUpMixedProject();

    const outdated = getSpecValue(await runOutdated([]));
    const plain = `Package          Dependency  Locked  Update  Newest
json             direct      1.0.0   1.2.0   2.0.0
@acme/file_path  indirect    2.0.0   2.1.0   3.0.0
`;

    expect(outdated.namedPackages).toBeNull();
    expect(drawSpecResult(outdatedCommand, outdated)).toEqual({
      person: `
  Package   Dependency   Locked   Update   Newest
  json      direct       1.0.0    1.2.0    2.0.0

  1 indirect package is outdated too, --verbose lists it

  Next   b update
`,
      plain: plain,
    });
    expect(drawSpecResult(outdatedCommand, outdated, { isVerbose: true })).toEqual({
      person: `
  Package           Dependency   Locked   Update   Newest
  json              direct       1.0.0    1.2.0    2.0.0
  @acme/file_path   indirect     2.0.0    2.1.0    3.0.0

  Next   b update
`,
      plain: plain,
    });
  });

  it('says for a person that only indirect packages are outdated, with the update that moves them', async () =>
  {
    publishSpecPackage('http', ['1.0.0'], { dependencies: { '1.0.0': { json: '^1.0.0', yaml: '^1.0.0' } } });
    publishSpecPackage('json', ['1.0.0', '1.2.0'], { deprecations: { '1.0.0': specDeprecation } });
    publishSpecPackage('yaml', ['1.0.0', '1.1.0']);
    specWorld.manifest = buildSpecManifest({ http: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({
      http: buildLockedRegistryPackage('http', '1.0.0', ['json', 'yaml']),
      json: buildLockedRegistryPackage('json', '1.0.0'),
      yaml: buildLockedRegistryPackage('yaml', '1.0.0'),
    });

    const outdated = getSpecValue(await runOutdated([]));

    expect(drawSpecResult(outdatedCommand, outdated).person).toBe(`
  2 indirect packages are outdated, --verbose lists them

  ▲ Deprecated: 1 package
    json 1.0.0, succeeded by @acme/fetch: No longer maintained.
    A deprecated version still installs as before

  Next   b update
`);
  });

  it('writes nothing, also with CI set, and reads each document once', async () =>
  {
    setUpMixedProject();

    getSpecValue(await runOutdated([], { CI: 'true' }));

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
    const updated = await runSpecUpdate({ context: buildSpecCommandContext() });
    const updatedPackages = specWorld.savedLockfiles[0]?.packages ?? {};

    expect(updated.success).toBe(true);

    for (const outdatedPackage of outdated.packages)
    {
      const updatedEntry = updatedPackages[outdatedPackage.name];

      expect(updatedEntry?.source === 'registry' ? updatedEntry.version : null).toBe(outdatedPackage.updateVersion);
    }
  });

  it('lists only the named packages, an indirect one for a person too, and names the update with the same names', async () =>
  {
    setUpMixedProject();

    const outdated = getSpecValue(await runOutdated(['@acme/file_path', 'yaml']));

    expect(outdated.namedPackages).toEqual(['acme__file_path', 'yaml']);
    expect(outdated.packages.map((outdatedPackage) => outdatedPackage.name)).toEqual(['acme__file_path']);
    expect(drawSpecResult(outdatedCommand, outdated).person).toBe(`
  Package           Dependency   Locked   Update   Newest
  @acme/file_path   indirect     2.0.0    2.1.0    3.0.0

  Next   b update @acme/file_path yaml
`);
  });

  it('answers not-found with the usage of bell outdated for a name the lockfile does not lock from the registry', async () =>
  {
    setUpMixedProject();

    const outdated = await runOutdated(['local_lib']);

    expect(outdated).toMatchObject({ success: false, error: { code: 'not-found' } });
    expect(outdated.success ? null : outdated.error.fix).toContain('bell outdated [<name>...]');
  });

  it('answers not-installed for a project without a lockfile, naming the same command to run again', async () =>
  {
    publishSpecPackage('json', ['1.0.0']);
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });

    const outdated = await runOutdated(['json']);

    expect(outdated).toMatchObject({ success: false, error: { code: 'not-installed' } });
    expect(outdated.success ? null : outdated.error.fix).toContain('bell outdated json');
    expect(specWorld.writes).toEqual([]);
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

  it('names each asked package locked at a deprecated version, outdated or on its newest version', async () =>
  {
    publishSpecPackage('json', ['1.0.0', '1.2.0'], { deprecations: { '1.0.0': specDeprecation } });
    publishSpecPackage('yaml', ['1.1.0'], { deprecations: { '1.1.0': { ...specDeprecation, successor: null } } });
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0', yaml: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({
      json: buildLockedRegistryPackage('json', '1.0.0'),
      yaml: buildLockedRegistryPackage('yaml', '1.1.0'),
    });

    const outdated = getSpecValue(await runOutdated([]));
    const outdatedYaml = getSpecValue(await runOutdated(['yaml']));

    expect(outdated.packages.map((outdatedPackage) => outdatedPackage.name)).toEqual(['json']);
    expect(outdated.deprecated).toEqual([
      { name: 'json', version: '1.0.0', deprecation: specDeprecation },
      { name: 'yaml', version: '1.1.0', deprecation: { ...specDeprecation, successor: null } },
    ]);
    expect(drawSpecResult(outdatedCommand, outdated)).toEqual({
      person: `
  Package   Dependency   Locked   Update   Newest
  json      direct       1.0.0    1.2.0    1.2.0

  ▲ Deprecated: 2 packages
    json 1.0.0, succeeded by @acme/fetch: No longer maintained.
    yaml 1.1.0: No longer maintained.
    A deprecated version still installs as before

  Next   b update
`,
      plain: `Package  Dependency  Locked  Update  Newest
json     direct      1.0.0   1.2.0   1.2.0
warning  Deprecated: 2 packages
  json 1.0.0, succeeded by @acme/fetch: No longer maintained.
  yaml 1.1.0: No longer maintained.
  A deprecated version still installs as before
`,
    });
    expect(drawSpecResult(outdatedCommand, outdatedYaml).plain).toBe(`Every listed package is on its newest version
warning  Deprecated: 1 package
  yaml 1.1.0: No longer maintained.
  A deprecated version still installs as before
`);
  });

  it('leaves out a package the project now takes from a path, and does not read its document', async () =>
  {
    publishSpecPackage('json', ['1.0.0', '1.2.0'], { deprecations: { '1.0.0': specDeprecation } });
    specWorld.manifest = buildSpecManifest({ json: { path: '../json' } });
    specWorld.locals = { [toSpecName('json')]: { manifest: buildSpecManifest({}), path: '../json' } };
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.0.0') });

    expect(getSpecValue(await runOutdated([]))).toEqual({ namedPackages: null, packages: [], deprecated: [] });
    expect(specWorld.documentReads).toEqual([]);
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

  it.each([
    { title: 'a young fix as one that does not wait', young: [{ version: '1.0.1' }], update: '1.0.1', waits: false },
    {
      title: 'a second young version behind the fix as one that waits',
      young: [{ version: '1.0.1' }, { version: '1.0.2' }],
      update: '1.0.1',
      waits: true,
    },
    {
      title: 'a young version without a word on its advisories as one that waits',
      young: [{ version: '1.0.1', advisories: null }],
      update: '1.0.0',
      waits: true,
    },
  ])('shows $title', async ({ young, update, waits }) =>
  {
    publishSpecAgedPackage('json', [
      { version: '1.0.0', advisories: [buildSpecVersionAdvisory()] },
      ...young.map((version) => ({ ...version, hoursAgo: 3 })),
    ]);
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.0.0') });

    const outdated = getSpecValue(await runOutdated([]));

    expect(outdated.packages).toMatchObject([{
      updateVersion: update,
      newestVersion: young.at(-1)?.version,
      newestComesOfAgeAt: waits ? '2026-01-03T21:00:00.000Z' : null,
    }]);
    expect(drawSpecResult(outdatedCommand, outdated).plain.includes('younger than')).toBe(waits);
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

  it('suggests trying --latest only for direct ranges when an ordinary update would change nothing', async () =>
  {
    publishSpecPackage('json', ['1.0.0', '2.0.0']);
    publishSpecPackage('acme__file_path', ['1.0.0', '2.0.0']);
    publishSpecPackage('yaml', ['1.0.0', '2.0.0'], { platforms: { '2.0.0': 'refused' } });
    publishSpecPackage('other', ['1.0.0', '2.0.0']);
    specWorld.manifest = buildSpecManifest(
      { json: '1.0.0', acme__file_path: '^1.0.0', yaml: '~1.0.0' },
      { unsafeDependencies: { other: '^1.0.0' } },
    );
    specWorld.lockfile = buildSpecLockfile({
      json: buildLockedRegistryPackage('json', '1.0.0'),
      acme__file_path: buildLockedRegistryPackage('acme__file_path', '1.0.0'),
      yaml: buildLockedRegistryPackage('yaml', '1.0.0'),
      other: buildLockedRegistryPackage('other', '1.0.0'),
    });
    const outdated = getSpecValue(await runOutdated([]));
    const output = drawSpecResult(outdatedCommand, outdated);

    expect(output.person).toContain('b update --latest @acme/file_path json');
    expect(output.person).not.toContain('json yaml');
    expect(output.plain).not.toContain('--latest');
    expect(drawSpecResult(outdatedCommand, getSpecValue(await runOutdated(['yaml']))).person).not.toContain('--latest');
    expect(drawSpecResult(outdatedCommand, getSpecValue(await runOutdated(['other']))).person).not.toContain(
      '--latest',
    );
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

  it('names in one error each document a run offline lacks, also of packages the update would drop', async () =>
  {
    publishSpecPackage('http', ['1.0.0']);
    specWorld.manifest = buildSpecManifest({ http: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({
      http: buildLockedRegistryPackage('http', '1.0.0'),
      json: buildLockedRegistryPackage('json', '1.0.0'),
      yaml: buildLockedRegistryPackage('yaml', '0.3.0'),
    });

    const error = getSpecError(
      await outdatedCommand.run({ options: {}, positionals: [] }, buildSpecOfflineCommandContext()),
    );

    expect(error.code).toBe('not-stored');
    expect(error.message).toContain('does not hold the document of json and the document of yaml.');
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
