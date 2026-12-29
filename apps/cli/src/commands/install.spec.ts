import { resolve } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { LockedPackage } from '@rattlebell/contract/lockfile';
import type { VersionYank } from '@rattlebell/contract/package-document';
import type { CombinationRefusal } from '@rattlebell/resolver/version-refusals';

import type { PassedOverPackage } from '../resolve/resolve.ts';
import type { InstallCommandResult } from './install.ts';

import { buildSpecVersionAdvisory, specDeprecation } from '@rattlebell/contract/package-document.fixtures';

import '../testing/dependency-command-mocks.ts';

import { getSpecValue } from '../testing/bell-result.ts';
import { countTerminalWrites } from '../testing/command-context.ts';
import { specLockedRelease } from '../testing/compiler-release.ts';
import {
  addSpecStoredPackage,
  buildLockedRegistryPackage,
  buildSpecCommandContext,
  buildSpecHttpDocument,
  buildSpecLockedHttpWithJson,
  buildSpecLockfile,
  buildSpecManifest,
  buildSpecPinnedLockfile,
  buildSpecPinnedManifest,
  emptyCrateLinkChanges,
  emptyInstallReport,
  getSpecStoreFolderPath,
  publishSpecPackage,
  resetSpecWorld,
  setSpecIntegrityMismatch,
  setSpecTarballFault,
  SPEC_PROJECT_FOLDER_PATH,
  specJsonDocument,
  specWorld,
  toSpecName,
  toSpecVersion,
} from '../testing/dependency-commands.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { installingCommands, specTwoDependenciesManifest } from '../testing/installing-commands.ts';
import { buildSpecIntegrity } from '../testing/package-documents.ts';
import { buildRunDocumentLoader, installCommand, loadFrozenInstall } from './install.ts';

vi.mock('../resolve/resolve.ts', async () =>
{
  const kit = await import('../testing/dependency-commands.ts');

  return kit.fakeResolveModule;
});

const runInstall = (frozenLockfile: boolean | null, env: Record<string, string> = {}): Promise<
  BellResult<InstallCommandResult>
> =>
{
  return installCommand.run(
    { options: { 'frozen-lockfile': frozenLockfile }, positionals: [] },
    buildSpecCommandContext(env),
  );
};

const setUpTwoRegistryDependencies = (): void =>
{
  publishSpecPackage('json', ['1.0.0', '1.2.0', '2.0.0']);
  publishSpecPackage('acme__file_path', ['2.1.0']);
  specWorld.manifest = specTwoDependenciesManifest;
};

const lockedTwoRegistryDependencies = buildSpecLockfile({
  json: buildLockedRegistryPackage('json', '1.2.0'),
  acme__file_path: buildLockedRegistryPackage('acme__file_path', '2.1.0'),
});

const lockedThreeRegistryDependencies = buildSpecLockfile({
  ...lockedTwoRegistryDependencies.packages,
  hello_anthropic: buildLockedRegistryPackage('hello_anthropic', '1.0.0'),
});

const jsonYank: VersionYank = {
  message: 'Corrupts the cache on Windows; use 1.2.1.',
  yankedAt: '2026-12-01T00:00:00.000Z',
};

const setUpLockedYankedVersion = (): void =>
{
  publishSpecPackage('json', ['1.0.0', '1.2.0', '2.0.0'], { yanks: { '1.2.0': jsonYank } });
  publishSpecPackage('acme__file_path', ['2.1.0']);
  specWorld.manifest = specTwoDependenciesManifest;
  specWorld.lockfile = lockedTwoRegistryDependencies;
};

// An install that found every package in place, but for the fields a case gives.
const buildSpecInstallResult = (fields: Partial<InstallCommandResult> = {}): InstallCommandResult =>
{
  return {
    packages: lockedTwoRegistryDependencies.packages,
    lockfileChanged: false,
    downloaded: [],
    links: emptyCrateLinkChanges,
    ...emptyInstallReport,
    move: { pin: null, hasReplacedLockfile: false },
    ...fields,
  };
};

const httpCombinationMissing: CombinationRefusal = {
  kind: 'combination-missing',
  holder: { name: toSpecName('http'), version: toSpecVersion('1.0.0') },
  acceptedWith: [{ [toSpecName('json')]: toSpecVersion('1.0.0') }],
};

const setUpHttpWithJson = (acceptedCombinations: Record<string, string>[]): void =>
{
  specWorld.documents.push(buildSpecHttpDocument(acceptedCombinations), specJsonDocument);
  specWorld.manifest = buildSpecManifest({ http: '^1.0.0', json: '^1.0.0' });
};

describe('each command that installs', () =>
{
  beforeEach(() =>
  {
    resetSpecWorld();
    setUpTwoRegistryDependencies();
  });

  it.each(installingCommands)('$title keeps an edit of both project files made while it resolves', async (command) =>
  {
    const edit = { description: 'Edited while the command resolved.', rattle: buildSpecPinnedManifest({}).rattle };
    // Another entry than the registry lists, so the written one is the one of the edit.
    const lockedToolchain = { ...specLockedRelease, proofKitIntegrity: null };

    specWorld.editDuringDocumentRead = () =>
    {
      specWorld.manifest = { ...specWorld.manifest, ...edit };
      specWorld.lockfile = { ...buildSpecLockfile({}), toolchain: lockedToolchain };
    };

    expect(await command.run(buildSpecCommandContext())).toMatchObject({ success: true });
    expect(specWorld.manifest).toEqual({ ...command.manifest, ...edit });
    expect(specWorld.savedLockfiles).toMatchObject([{ toolchain: lockedToolchain }]);
  });

  it.each(installingCommands)('$title writes the toolchain the registry lists for the pin', async (command) =>
  {
    specWorld.manifest = { ...specWorld.manifest, rattle: buildSpecPinnedManifest({}).rattle };

    expect(await command.run(buildSpecCommandContext())).toMatchObject({ success: true });
    expect(specWorld.savedLockfiles).toMatchObject([{ toolchain: specLockedRelease }]);
    expect(specWorld.toolchainListReadCount).toBe(1);
  });

  it.each(installingCommands)('$title answers a failed record of the project and writes nothing', async (command) =>
  {
    specWorld.linkedProjectFailure = {
      code: 'file-system-failed',
      message: 'rattlebell could not create the folder /store/.projects: the file system answered EACCES.',
      fix: 'Fix the rights of /store.',
    };

    expect(await command.run(buildSpecCommandContext())).toEqual({
      success: false,
      error: specWorld.linkedProjectFailure,
    });
    expect(specWorld.writes).toEqual([]);
    expect(specWorld.tarballFetches).toEqual([]);
  });

  it.each(installingCommands)('$title writes neither file nor a link after a failed download', async (command) =>
  {
    setSpecTarballFault('json', '1.2.0', 'not-found');

    expect(await command.run(buildSpecCommandContext())).toMatchObject({
      success: false,
      error: { code: 'not-found' },
    });
    expect([specWorld.savedManifests, specWorld.savedLockfiles, specWorld.savedLinks]).toEqual([[], [], []]);
  });

  it.each(installingCommands)('$title writes nothing to the terminal', async (command) =>
  {
    expect(await countTerminalWrites(() => command.run(buildSpecCommandContext()))).toBe(0);
    expect(specWorld.savedLinks).toHaveLength(1);
  });
});

describe('installCommand', () =>
{
  beforeEach(() =>
  {
    resetSpecWorld();
  });

  it('resolves a fresh project, records it, adds each tarball with its integrity, writes the lockfile, and links it', async () =>
  {
    setUpTwoRegistryDependencies();

    const installed = await runInstall(null);

    expect(installed).toEqual({
      success: true,
      value: {
        packages: lockedTwoRegistryDependencies.packages,
        lockfileChanged: true,
        downloaded: ['json', 'acme__file_path'],
        links: emptyCrateLinkChanges,
        ...emptyInstallReport,
        move: { pin: null, hasReplacedLockfile: false },
      },
    });
    expect(specWorld.savedLockfiles).toEqual([lockedTwoRegistryDependencies]);
    expect(specWorld.storeAdds.toSorted((left, right) => left.name.localeCompare(right.name))).toEqual([
      {
        name: 'acme__file_path',
        version: '2.1.0',
        expectedIntegrity: buildSpecIntegrity('acme__file_path', '2.1.0'),
        archiveText: 'tarball of acme__file_path@2.1.0',
      },
      {
        name: 'json',
        version: '1.2.0',
        expectedIntegrity: buildSpecIntegrity('json', '1.2.0'),
        archiveText: 'tarball of json@1.2.0',
      },
    ]);
    expect(specWorld.savedLinks).toEqual([{
      json: getSpecStoreFolderPath('json', '1.2.0'),
      acme__file_path: getSpecStoreFolderPath('acme__file_path', '2.1.0'),
    }]);
    expect(specWorld.writes).toEqual(['record', 'package', 'package', 'lockfile', 'links']);
    expect(specWorld.linkedProjectFolderPaths).toEqual([SPEC_PROJECT_FOLDER_PATH]);
  });

  it('keeps the toolchain entry the pin picks when it writes the lockfile, and reads no list for it', async () =>
  {
    setUpTwoRegistryDependencies();
    specWorld.manifest = buildSpecPinnedManifest({ json: '^1.0.0', acme__file_path: '^2.0.0' });
    specWorld.lockfile = buildSpecPinnedLockfile({});

    await runInstall(null);

    expect(specWorld.savedLockfiles).toEqual([buildSpecPinnedLockfile(lockedTwoRegistryDependencies.packages)]);
    expect(specWorld.toolchainListReadCount).toBe(0);
  });

  it('drops the toolchain entry of a project without a pin, and reads no list for it', async () =>
  {
    setUpTwoRegistryDependencies();
    specWorld.lockfile = buildSpecPinnedLockfile(lockedTwoRegistryDependencies.packages);

    await runInstall(null);

    expect(specWorld.savedLockfiles).toEqual([lockedTwoRegistryDependencies]);
    expect(specWorld.toolchainListReadCount).toBe(0);
  });

  it('answers the packages it fetched as downloaded, and the link changes of saveCrateLinks as they are', async () =>
  {
    setUpTwoRegistryDependencies();
    addSpecStoredPackage('acme__file_path', '2.1.0');
    specWorld.linkChanges = { added: [toSpecName('json')], replaced: [], removed: [toSpecName('yaml')] };

    const installed = await runInstall(null);

    expect(installed).toMatchObject({
      success: true,
      value: { downloaded: ['json'], links: { added: ['json'], replaced: [], removed: ['yaml'] } },
    });
  });

  it('answers lockfileChanged false on a second install and fetches nothing again', async () =>
  {
    setUpTwoRegistryDependencies();
    await runInstall(null);

    const fetchCount = specWorld.tarballFetches.length;
    const installed = await runInstall(null);

    expect(installed).toMatchObject({ success: true, value: { lockfileChanged: false, downloaded: [] } });
    expect(specWorld.tarballFetches).toHaveLength(fetchCount);
    expect(specWorld.savedLockfiles).toHaveLength(1);
    expect(specWorld.savedLinks).toHaveLength(2);
  });

  it('installs from a fitting lockfile with --frozen-lockfile without writing it, reading each document for the yank report', async () =>
  {
    setUpTwoRegistryDependencies();
    specWorld.lockfile = lockedTwoRegistryDependencies;

    const installed = await runInstall(true);

    expect(installed).toMatchObject({
      success: true,
      value: { lockfileChanged: false, yanks: emptyInstallReport.yanks },
    });
    expect(specWorld.documentReads.toSorted()).toEqual(['acme__file_path', 'json']);
    expect(specWorld.savedLockfiles).toEqual([]);
    expect(specWorld.savedLinks).toHaveLength(1);
  });

  it('installs a locked yanked version, reports it with its yank, and reads each document once', async () =>
  {
    setUpLockedYankedVersion();

    const installed = await runInstall(null);

    expect(installed).toMatchObject({
      success: true,
      value: {
        packages: lockedTwoRegistryDependencies.packages,
        lockfileChanged: false,
        yanks: { yanked: [{ name: 'json', version: '1.2.0', yank: jsonYank }], unchecked: [] },
      },
    });
    expect(specWorld.documentReads.toSorted()).toEqual(['acme__file_path', 'json']);
    expect(specWorld.savedLinks).toHaveLength(1);
  });

  it('reports a locked yanked version in a frozen install', async () =>
  {
    setUpLockedYankedVersion();

    const installed = await runInstall(true);

    expect(installed).toMatchObject({
      success: true,
      value: { yanks: { yanked: [{ name: 'json', version: '1.2.0', yank: jsonYank }], unchecked: [] } },
    });
  });

  it.each([
    {
      title: 'whose document does not load',
      publish: (): void => undefined,
      code: 'not-found',
    },
    {
      title: 'its document does not list',
      publish: (): void => publishSpecPackage('json', ['1.0.0']),
      code: 'version-not-accepted',
    },
    {
      title: 'the platform has not accepted',
      publish: (): void => publishSpecPackage('json', ['1.2.0'], { platforms: { '1.2.0': 'refused' } }),
      code: 'version-not-accepted',
    },
  ])('fails a frozen install on a locked version $title, before any write', async (example) =>
  {
    example.publish();
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.2.0') });
    addSpecStoredPackage('json', '1.2.0');

    const installed = await runInstall(true);

    expect(installed).toMatchObject({ success: false, error: { code: example.code } });
    expect(specWorld.writes).toEqual([]);
    expect(specWorld.tarballFetches).toEqual([]);
  });

  it('installs a waived package from a frozen lockfile whose document does not load, and reports it as unchecked', async () =>
  {
    specWorld.manifest = buildSpecManifest({}, { unsafeDependencies: { json: '^1.0.0' } });
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.2.0') });
    addSpecStoredPackage('json', '1.2.0');

    const installed = await runInstall(true);

    expect(installed).toMatchObject({
      success: true,
      value: { yanks: { yanked: [], unchecked: [{ name: 'json', error: { code: 'not-found' } }] } },
    });
    expect(specWorld.savedLinks).toEqual([{ json: getSpecStoreFolderPath('json', '1.2.0') }]);
  });

  it('installs a deprecated version like any other and reports it, also from a frozen lockfile', async () =>
  {
    const deprecated = [{ name: 'json', version: '1.2.0', deprecation: specDeprecation }];

    publishSpecPackage('json', ['1.0.0', '1.2.0'], { deprecations: { '1.2.0': specDeprecation } });
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });

    expect(await runInstall(null)).toMatchObject({
      success: true,
      value: { downloaded: ['json'], deprecated: deprecated },
    });
    expect(await runInstall(true)).toMatchObject({ success: true, value: { downloaded: [], deprecated: deprecated } });
  });

  it('shows the deprecated packages as one block, each on one line whatever its message holds', () =>
  {
    const result = buildSpecInstallResult({
      deprecated: [
        { name: toSpecName('acme__http'), version: toSpecVersion('1.2.0'), deprecation: specDeprecation },
        {
          name: toSpecName('json'),
          version: toSpecVersion('1.2.0'),
          deprecation: { ...specDeprecation, successor: null, message: 'Old.\nerror  \u202eforged' },
        },
      ],
    });

    expect(drawSpecResult(installCommand, result)).toEqual({
      person: `
  ✓ 2 packages   2 cached
  ✓ Lockfile     unchanged

  ▲ Deprecated: 2 packages
    @acme/http 1.2.0, succeeded by @acme/fetch: No longer maintained.
    json 1.2.0: Old. error forged
    A deprecated version still installs as before

  Next   b build
`,
      plain: `2 packages  2 cached
Lockfile    unchanged
Links       2 already in place in .rattlebell/crates
warning  Deprecated: 2 packages
  @acme/http 1.2.0, succeeded by @acme/fetch: No longer maintained.
  json 1.2.0: Old. error forged
  A deprecated version still installs as before
`,
    });
  });

  it('installs a version an advisory reaches and reports it, also from a frozen lockfile', async () =>
  {
    const advisory = buildSpecVersionAdvisory();

    publishSpecPackage('json', ['1.2.0'], { advisories: { '1.2.0': [advisory] } });
    publishSpecPackage('yaml', ['0.3.0'], { advisories: { '0.3.0': null } });
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0', yaml: '^0.3.0' });

    const advisories = {
      affected: [{ name: 'json', version: '1.2.0', advisory: advisory }],
      unserved: ['yaml'],
      fixCommand: 'bell audit --fix --registry https://r.test',
    };

    expect(await runInstall(null)).toMatchObject({ success: true, value: { advisories: advisories } });
    expect(await runInstall(true)).toMatchObject({ success: true, value: { advisories: advisories } });
  });

  it('shows each advisory on one line below the yanked packages, and counts the packages it reaches', () =>
  {
    const json = { name: toSpecName('json'), version: toSpecVersion('1.2.0') };
    const result = buildSpecInstallResult({
      yanks: { yanked: [{ ...json, yank: jsonYank }], unchecked: [] },
      deprecated: [{ ...json, deprecation: specDeprecation }],
      advisories: {
        affected: [
          { ...json, advisory: buildSpecVersionAdvisory() },
          {
            ...json,
            advisory: buildSpecVersionAdvisory({
              id: 'RATTLEBELL-2026-0002',
              severity: 'low',
              fixed: null,
              message: 'Slow.\nerror  \u202eforged',
            }),
          },
        ],
        unserved: [toSpecName('yaml')],
        fixCommand: 'bell audit --fix',
      },
    });

    expect(drawSpecResult(installCommand, result)).toEqual({
      person: `
  ✓ 2 packages   2 cached
  ✓ Lockfile     unchanged

  ▲ Yanked, but still locked: 1 package
    json 1.2.0: Corrupts the cache on Windows; use 1.2.1.
    A locked version stays installed, but a new resolution does not take it

  ▲ Reached by a security advisory: 1 package
    json 1.2.0: RATTLEBELL-2026-0001 (high), fixed in 1.4.2: A crafted path escapes the folder it
    is joined to.
    json 1.2.0: RATTLEBELL-2026-0002 (low), no version fixes it yet: Slow. error forged
    b audit --fix moves to a version no advisory reaches, where the ranges allow one

  ▲ Deprecated: 1 package
    json 1.2.0, succeeded by @acme/fetch: No longer maintained.
    A deprecated version still installs as before

  Next   b build
`,
      plain: `2 packages  2 cached
Lockfile    unchanged
Links       2 already in place in .rattlebell/crates
warning  Yanked, but still locked: 1 package
  json 1.2.0: Corrupts the cache on Windows; use 1.2.1.
  A locked version stays installed, but a new resolution does not take it
warning  Reached by a security advisory: 1 package
  json 1.2.0: RATTLEBELL-2026-0001 (high), fixed in 1.4.2: A crafted path escapes the folder it is joined to.
  json 1.2.0: RATTLEBELL-2026-0002 (low), no version fixes it yet: Slow. error forged
  \`bell audit --fix\` moves to a version no advisory reaches, where the ranges allow one
warning  Deprecated: 1 package
  json 1.2.0, succeeded by @acme/fetch: No longer maintained.
  A deprecated version still installs as before
`,
    });
  });

  it('shows the yanked and the unchecked packages, each kind as one block with a line per package', () =>
  {
    const result = buildSpecInstallResult({
      yanks: {
        yanked: [{ name: toSpecName('acme__file_path'), version: toSpecVersion('2.1.0'), yank: jsonYank }],
        unchecked: [
          { name: toSpecName('json'), error: { code: 'not-found', message: 'Nothing at json.', fix: 'Publish it.' } },
          { name: toSpecName('yaml'), error: { code: 'internal', message: 'The registry failed.', fix: 'Retry.' } },
        ],
      },
    });

    expect(drawSpecResult(installCommand, result)).toEqual({
      person: `
  ✓ 2 packages   2 cached
  ✓ Lockfile     unchanged

  ▲ Yanked, but still locked: 1 package
    @acme/file_path 2.1.0: Corrupts the cache on Windows; use 1.2.1.
    A locked version stays installed, but a new resolution does not take it

  ▲ Could not check 2 packages for a yank, an advisory, or the platform checks
    json: its document did not load. Nothing at json.
    yaml: its document did not load. The registry failed.

  Next   b build
`,
      plain: `2 packages  2 cached
Lockfile    unchanged
Links       2 already in place in .rattlebell/crates
warning  Yanked, but still locked: 1 package
  @acme/file_path 2.1.0: Corrupts the cache on Windows; use 1.2.1.
  A locked version stays installed, but a new resolution does not take it
warning  Could not check 2 packages for a yank, an advisory, or the platform checks
  json: its document did not load. Nothing at json.
  yaml: its document did not load. The registry failed.
`,
    });
  });

  it('shows the waived packages with the list and the state, the passed-over versions, and how to take a young one', () =>
  {
    const result = buildSpecInstallResult({
      platform: {
        unsafe: [
          {
            name: toSpecName('json'),
            version: toSpecVersion('1.2.3'),
            list: 'unsafeDependencies',
            state: 'pending',
            platformRefusal: { kind: 'not-accepted', state: 'pending' },
            combinationRefusal: null,
          },
          {
            name: toSpecName('yaml'),
            version: toSpecVersion('1.3.0'),
            list: 'unsafeDependencies',
            state: 'accepted',
            platformRefusal: null,
            combinationRefusal: null,
          },
          {
            name: toSpecName('hello_anthropic'),
            version: toSpecVersion('1.0.0'),
            list: 'unsafeDependencies',
            state: 'not-checked',
            platformRefusal: { kind: 'not-accepted', state: 'not-checked' },
            combinationRefusal: null,
          },
          {
            name: toSpecName('http'),
            version: toSpecVersion('1.0.0'),
            list: 'unsafeDependencies',
            state: 'accepted',
            platformRefusal: null,
            combinationRefusal: httpCombinationMissing,
          },
          {
            name: toSpecName('toml'),
            version: toSpecVersion('1.0.0'),
            list: 'unsafeDependencies',
            state: 'accepted',
            platformRefusal: null,
            combinationRefusal: { kind: 'combinations-unlisted' },
          },
          {
            name: toSpecName('ratgrep'),
            version: toSpecVersion('0.1.0'),
            list: 'failedProofDependencies',
            state: 'refused',
            platformRefusal: { kind: 'not-accepted', state: 'refused' },
            combinationRefusal: null,
          },
          {
            name: toSpecName('zip'),
            version: toSpecVersion('0.2.0'),
            list: 'failedProofDependencies',
            state: 'accepted',
            platformRefusal: null,
            combinationRefusal: null,
          },
        ],
      },
      passedOver: [{
        name: toSpecName('acme__file_path'),
        version: toSpecVersion('1.2.0'),
        passedOver: [
          { version: toSpecVersion('1.3.0'), reason: { kind: 'not-accepted', state: 'pending' } },
          { version: toSpecVersion('1.2.5'), reason: { kind: 'yanked' } },
          {
            version: toSpecVersion('1.2.4'),
            reason: {
              kind: 'too-young',
              comesOfAgeAt: '2026-12-24T00:00:00.000Z',
              remainingMs: 7_200_000,
              acceptanceRefusal: null,
            },
          },
          { version: toSpecVersion('1.2.3'), reason: httpCombinationMissing },
          { version: toSpecVersion('1.2.2'), reason: { kind: 'combinations-unlisted' } },
        ],
      }],
      releaseAgeExclusion: {
        versions: [{ name: toSpecName('acme__file_path'), version: toSpecVersion('1.2.4'), outgrownList: null }],
        entries: ['acme__*'],
        addCommands: [],
        commandsAfterEntries: ['bell update --registry https://r.test @acme/file_path'],
      },
    });

    expect(drawSpecResult(installCommand, result)).toEqual({
      person: `
  ✓ 2 packages   2 cached
  ✓ Lockfile     unchanged

  ▲ The project waives the platform check of 5 packages
    json 1.2.3 (in unsafeDependencies): its check at the platform still runs
    hello_anthropic 1.0.0 (in unsafeDependencies): the platform has not checked it, and checks it
    only when somebody asks
    http 1.0.0 (in unsafeDependencies): the platform accepted http 1.0.0 only with json 1.0.0
    toml 1.0.0 (in unsafeDependencies): accepted at the platform, but its registry does not list
    with which dependencies
    ratgrep 0.1.0 (in failedProofDependencies): the platform refused its proof

  ▲ No longer in need of a waiver: 2 packages
    yaml 1.3.0 (in unsafeDependencies): the platform accepts it now
    zip 0.2.0 (in failedProofDependencies): the platform accepts it now

  ▲ Passed over versions of 1 package
    took @acme/file_path 1.2.0, passed over 1.3.0 (its check at the platform still runs), 1.2.5
    (yanked), 1.2.4 (proved, but younger than the minimum release age until
    2026-12-24T00:00:00.000Z, in 2 hours), 1.2.3 (the platform accepted http 1.0.0 only with json
    1.0.0), 1.2.2 (accepted at the platform, but its registry does not list with which
    dependencies)

  ▲ 1 version is younger than the minimum release age
    To take @acme/file_path 1.2.4 now, add "acme__*" to minimumReleaseAgeExclude in
    rattlebell.json, then run b update --registry https://r.test @acme/file_path.

  Next   b build
`,
      plain: `2 packages  2 cached
Lockfile    unchanged
Links       2 already in place in .rattlebell/crates
warning  The project waives the platform check of 5 packages
  json 1.2.3 (in unsafeDependencies): its check at the platform still runs
  hello_anthropic 1.0.0 (in unsafeDependencies): the platform has not checked it, and checks it only when somebody asks
  http 1.0.0 (in unsafeDependencies): the platform accepted http 1.0.0 only with json 1.0.0
  toml 1.0.0 (in unsafeDependencies): accepted at the platform, but its registry does not list with which dependencies
  ratgrep 0.1.0 (in failedProofDependencies): the platform refused its proof
warning  No longer in need of a waiver: 2 packages
  yaml 1.3.0 (in unsafeDependencies): the platform accepts it now
  zip 0.2.0 (in failedProofDependencies): the platform accepts it now
warning  Passed over versions of 1 package
  took @acme/file_path 1.2.0, passed over 1.3.0 (its check at the platform still runs), 1.2.5 (yanked), 1.2.4 (proved, but younger than the minimum release age until 2026-12-24T00:00:00.000Z, in 2 hours), 1.2.3 (the platform accepted http 1.0.0 only with json 1.0.0), 1.2.2 (accepted at the platform, but its registry does not list with which dependencies)
warning  1 version is younger than the minimum release age
  To take @acme/file_path 1.2.4 now, add "acme__*" to minimumReleaseAgeExclude in rattlebell.json, then run \`bell update --registry https://r.test @acme/file_path\`.
`,
    });
  });

  it('fails a frozen install on a pair of locked versions nobody accepted, before any write', async () =>
  {
    setUpHttpWithJson([{ json: '1.0.0' }]);
    specWorld.lockfile = buildSpecLockedHttpWithJson('1.1.0');

    const installed = await runInstall(true);

    expect(installed).toMatchObject({ success: false, error: { code: 'version-not-accepted' } });
    expect(installed.success ? null : installed.error.message).toContain(
      'http 1.0.0 (the platform accepted http 1.0.0 only with json 1.0.0)',
    );
    expect(specWorld.writes).toEqual([]);
    expect(specWorld.tarballFetches).toEqual([]);
  });

  it.each([
    { install: 'a frozen install', frozenLockfile: true },
    { install: 'an install that resolves', frozenLockfile: null },
  ])('keeps a locked graph the platform accepted, though it accepted a newer one since, in $install', async (example) =>
  {
    const locked = buildSpecLockedHttpWithJson('1.0.0');

    setUpHttpWithJson([{ json: '1.0.0' }, { json: '1.1.0' }]);
    specWorld.lockfile = locked;

    const installed = await runInstall(example.frozenLockfile);

    expect(installed).toMatchObject({ success: true, value: { packages: locked.packages, lockfileChanged: false } });
    expect(specWorld.savedLockfiles).toEqual([]);
  });

  it('installs a locked version the root waives by either list, and reports its list and its state', async () =>
  {
    publishSpecPackage('json', ['1.2.0'], { platforms: { '1.2.0': 'refused' } });
    publishSpecPackage('acme__file_path', ['2.1.0']);
    publishSpecPackage('hello_anthropic', ['1.0.0'], { platforms: { '1.0.0': 'not-checked' } });
    specWorld.manifest = buildSpecManifest({ acme__file_path: '^2.0.0' }, {
      unsafeDependencies: { hello_anthropic: '^1.0.0' },
      failedProofDependencies: { json: '1.2.0' },
    });
    specWorld.lockfile = lockedThreeRegistryDependencies;

    const installed = await runInstall(true);

    expect(installed).toMatchObject({
      success: true,
      value: {
        platform: {
          unsafe: [
            { name: 'json', version: '1.2.0', list: 'failedProofDependencies', state: 'refused' },
            { name: 'hello_anthropic', version: '1.0.0', list: 'unsafeDependencies', state: 'not-checked' },
          ],
        },
      },
    });
    expect(specWorld.savedLinks).toHaveLength(1);
  });

  it('carries the passed-over versions only of the names whose locked version this run changed or added', async () =>
  {
    publishSpecPackage('json', ['1.0.0', '1.2.0']);
    publishSpecPackage('acme__file_path', ['2.1.0']);
    specWorld.manifest = specTwoDependenciesManifest;
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.2.0') });
    const passedOverOf = (name: string): PassedOverPackage =>
    {
      return {
        name: toSpecName(name),
        version: toSpecVersion('1.0.0'),
        passedOver: [{ version: toSpecVersion('3.0.0'), reason: { kind: 'yanked' } }],
      };
    };
    specWorld.resolutionPassedOver = [passedOverOf('acme__file_path'), passedOverOf('json')];

    const installed = await runInstall(null);

    expect(installed).toMatchObject({ success: true, value: { passedOver: [passedOverOf('acme__file_path')] } });
  });

  it('carries the passed-over versions of a name the lockfile took from a path before and now locks from the registry', async () =>
  {
    publishSpecPackage('foo', ['1.0.0']);
    specWorld.manifest = buildSpecManifest({ foo: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({ foo: { source: 'path', path: '../foo', dependencies: [] } });
    const passedOver: PassedOverPackage = {
      name: toSpecName('foo'),
      version: toSpecVersion('1.0.0'),
      passedOver: [{ version: toSpecVersion('2.0.0'), reason: { kind: 'yanked' } }],
    };
    specWorld.resolutionPassedOver = [passedOver];

    const installed = await runInstall(null);

    expect(installed).toMatchObject({ success: true, value: { passedOver: [passedOver] } });
  });

  it('carries no passed-over versions in a frozen install, which resolves nothing', async () =>
  {
    setUpTwoRegistryDependencies();
    specWorld.lockfile = lockedTwoRegistryDependencies;
    specWorld.resolutionPassedOver = [{
      name: toSpecName('json'),
      version: toSpecVersion('1.2.0'),
      passedOver: [{ version: toSpecVersion('2.0.0'), reason: { kind: 'yanked' } }],
    }];

    const installed = await runInstall(true);

    expect(installed).toMatchObject({ success: true, value: { passedOver: [] } });
  });

  it('answers lockfile-frozen with CI set and no lockfile, and writes nothing', async () =>
  {
    setUpTwoRegistryDependencies();

    const installed = await runInstall(null, { CI: 'true' });

    expect(installed).toMatchObject({ success: false, error: { code: 'lockfile-frozen' } });
    expect(specWorld.writes).toEqual([]);
    expect(specWorld.tarballFetches).toEqual([]);
  });

  it('answers lockfile-frozen with --frozen-lockfile and a lockfile that no longer fits the manifest', async () =>
  {
    setUpTwoRegistryDependencies();
    specWorld.lockfile = lockedTwoRegistryDependencies;
    specWorld.manifest = buildSpecManifest({ json: '^2.0.0', acme__file_path: '^2.0.0' });

    const installed = await runInstall(true);

    expect(installed).toMatchObject({ success: false, error: { code: 'lockfile-frozen' } });
    expect(specWorld.writes).toEqual([]);
  });

  it('resolves and writes the lockfile with CI set and --no-frozen-lockfile', async () =>
  {
    setUpTwoRegistryDependencies();

    const installed = await runInstall(false, { CI: 'true' });

    expect(installed).toMatchObject({ success: true, value: { lockfileChanged: true } });
    expect(specWorld.savedLockfiles).toEqual([lockedTwoRegistryDependencies]);
  });

  it.each([
    { ci: '', freezes: false },
    { ci: '0', freezes: false },
    { ci: 'false', freezes: false },
    { ci: 'FALSE', freezes: false },
    { ci: 'true', freezes: true },
    { ci: '1', freezes: true },
  ])('freezes the lockfile for CI=$ci: $freezes', async ({ ci, freezes }) =>
  {
    setUpTwoRegistryDependencies();

    const installed = await runInstall(null, { CI: ci });

    expect(installed.success).toBe(!freezes);
  });

  it('passes on integrity-mismatch of the store and writes no link', async () =>
  {
    setUpTwoRegistryDependencies();
    setSpecIntegrityMismatch('json', '1.2.0');

    const installed = await runInstall(null);

    expect(installed).toMatchObject({ success: false, error: { code: 'integrity-mismatch' } });
    expect(specWorld.savedLinks).toEqual([]);
  });

  it('passes on not-found of the tarball and writes no link', async () =>
  {
    setUpTwoRegistryDependencies();
    setSpecTarballFault('json', '1.2.0', 'not-found');

    const installed = await runInstall(null);

    expect(installed).toMatchObject({ success: false, error: { code: 'not-found' } });
    expect(specWorld.savedLinks).toEqual([]);
  });

  it('answers internal naming the package and version for a tarball answer without a body', async () =>
  {
    setUpTwoRegistryDependencies();
    setSpecTarballFault('json', '1.2.0', 'no-body');

    const installed = await runInstall(null);

    expect(installed).toMatchObject({ success: false, error: { code: 'internal' } });
    expect(installed.success ? null : installed.error.message).toContain('json@1.2.0');
    expect(specWorld.savedLinks).toEqual([]);
  });

  it('passes on resolution-conflict and writes no file', async () =>
  {
    setUpTwoRegistryDependencies();
    specWorld.resolutionError = {
      code: 'resolution-conflict',
      message: 'Two ranges of json conflict.',
      fix: 'Align the ranges of json.',
    };

    const installed = await runInstall(null);

    expect(installed).toEqual({ success: false, error: specWorld.resolutionError });
    expect(specWorld.writes).toEqual([]);
  });

  it('links a path dependency to its folder resolved against the project folder and fetches nothing', async () =>
  {
    specWorld.manifest = buildSpecManifest({ local_lib: { path: '../lib' } });
    specWorld.locals = { [toSpecName('local_lib')]: { manifest: buildSpecManifest({}), path: '../lib' } };

    const installed = await runInstall(null);

    expect(installed).toMatchObject({ success: true });
    expect(specWorld.savedLinks).toEqual([{ local_lib: resolve('/work/lib') }]);
    expect(specWorld.tarballFetches).toEqual([]);
  });

  it('reports each activity, the download with its counts, and no download when nothing is fetched', async () =>
  {
    setUpTwoRegistryDependencies();
    addSpecStoredPackage('acme__file_path', '2.1.0');

    await runInstall(null);

    expect(specWorld.events).toEqual([
      { kind: 'activity', label: 'Resolving dependencies', progress: null },
      { kind: 'activity', label: 'Checking the locked versions', progress: null },
      { kind: 'activity', label: 'Downloading', progress: { done: 0, total: 1 } },
      { kind: 'activity', label: 'Downloading', progress: { done: 1, total: 1 } },
      { kind: 'activity', label: 'Linking packages', progress: null },
    ]);

    specWorld.events = [];
    await runInstall(null);

    expect(specWorld.events).toEqual([
      { kind: 'activity', label: 'Resolving dependencies', progress: null },
      { kind: 'activity', label: 'Checking the locked versions', progress: null },
      { kind: 'activity', label: 'Linking packages', progress: null },
    ]);
  });

  it('counts every package to fetch in the download, and reports no resolving for a frozen lockfile', async () =>
  {
    setUpTwoRegistryDependencies();
    specWorld.lockfile = lockedTwoRegistryDependencies;

    await runInstall(true);

    expect(specWorld.events).toEqual([
      { kind: 'activity', label: 'Checking the locked versions', progress: null },
      { kind: 'activity', label: 'Downloading', progress: { done: 0, total: 2 } },
      { kind: 'activity', label: 'Downloading', progress: { done: 1, total: 2 } },
      { kind: 'activity', label: 'Downloading', progress: { done: 2, total: 2 } },
      { kind: 'activity', label: 'Linking packages', progress: null },
    ]);
  });

  it('fetches on a rerun after a failed fetch only what the store lacks', async () =>
  {
    setUpTwoRegistryDependencies();
    setSpecTarballFault('acme__file_path', '2.1.0', 'not-found');
    await runInstall(null);
    specWorld.tarballFaults.clear();

    const fetchCount = specWorld.tarballFetches.length;
    const installed = await runInstall(null);

    expect(installed).toMatchObject({
      success: true,
      value: { lockfileChanged: true, downloaded: ['acme__file_path'] },
    });
    expect(specWorld.tarballFetches.slice(fetchCount)).toEqual(['acme__file_path@2.1.0']);
    expect(specWorld.savedLinks).toHaveLength(1);
  });

  it('answers as downloaded what it fetched before and after an edit of the project, without what the edit took out', async () =>
  {
    setUpTwoRegistryDependencies();
    publishSpecPackage('yaml', ['0.3.0']);
    specWorld.editDuringDocumentRead = () =>
    {
      specWorld.manifest = buildSpecManifest({ json: '^1.0.0', yaml: '^0.3.0' });
    };

    const installed = await runInstall(null);

    expect(installed).toMatchObject({ success: true, value: { downloaded: ['json', 'yaml'] } });
    expect(specWorld.tarballFetches.toSorted()).toEqual(['acme__file_path@2.1.0', 'json@1.2.0', 'yaml@0.3.0']);
    expect(Object.keys(specWorld.savedLinks[0] ?? {})).toEqual(['json', 'yaml']);
  });

  it.each([
    { install: 'a frozen install', frozenLockfile: true },
    { install: 'an install that resolves', frozenLockfile: null },
  ])(
    'takes no version the store holds under another integrity for the one the lockfile pins, in $install',
    async (example) =>
    {
      setUpTwoRegistryDependencies();
      specWorld.lockfile = lockedTwoRegistryDependencies;
      addSpecStoredPackage('acme__file_path', '2.1.0');
      // The archive another registry published as json 1.2.0, which an earlier install left in the store.
      addSpecStoredPackage('json', '1.2.0', buildSpecIntegrity('json of a stage', '1.2.0'));

      const installed = await runInstall(example.frozenLockfile);

      expect(installed).toMatchObject({ success: true, value: { lockfileChanged: false, downloaded: ['json'] } });
      expect(specWorld.storeAdds).toEqual([{
        name: 'json',
        version: '1.2.0',
        expectedIntegrity: buildSpecIntegrity('json', '1.2.0'),
        archiveText: 'tarball of json@1.2.0',
      }]);
      expect(specWorld.savedLinks).toEqual([{
        json: getSpecStoreFolderPath('json', '1.2.0'),
        acme__file_path: getSpecStoreFolderPath('acme__file_path', '2.1.0'),
      }]);
    },
  );
});

const lockedPathPackage: LockedPackage = { source: 'path', path: '../lib', dependencies: [] };

describe('loadFrozenInstall', () =>
{
  it('hands on the path dependencies, and reads each document through the loader it was given', async () =>
  {
    const documentNames: string[] = [];
    resetSpecWorld();
    publishSpecPackage('json', ['1.2.0']);
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0', local_lib: { path: '../lib' } });
    specWorld.locals = { [toSpecName('local_lib')]: { manifest: buildSpecManifest({}), path: '../lib' } };
    specWorld.lockfile = buildSpecLockfile({
      json: buildLockedRegistryPackage('json', '1.2.0'),
      local_lib: lockedPathPackage,
    });
    const context = buildSpecCommandContext({});
    const loadDocument = buildRunDocumentLoader(context);

    const frozen = getSpecValue(
      await loadFrozenInstall({
        context: context,
        projectFolderPath: SPEC_PROJECT_FOLDER_PATH,
        loadDocument: (name) =>
        {
          documentNames.push(name);

          return loadDocument(name);
        },
      }),
    );

    expect(frozen.locals).toEqual(specWorld.locals);
    expect(frozen.plan.lockfile).toEqual(specWorld.lockfile);
    expect(documentNames).toEqual(['json']);
  });
});

describe('the blocks of installCommand', () =>
{
  it.each<{ title: string; result: InstallCommandResult; person: string; plain: string; }>([
    {
      title: 'a fresh install',
      result: buildSpecInstallResult({
        lockfileChanged: true,
        downloaded: [toSpecName('json'), toSpecName('acme__file_path')],
        links: { added: [toSpecName('json'), toSpecName('acme__file_path')], replaced: [], removed: [] },
      }),
      person: `
  ✓ 2 packages   2 downloaded
  ✓ Lockfile     written

  Next   b build
`,
      plain: `2 packages  2 downloaded
Lockfile    written
Links       2 added in .rattlebell/crates
`,
    },
    {
      title: 'every origin and every link change at once',
      result: buildSpecInstallResult({
        packages: { ...lockedTwoRegistryDependencies.packages, [toSpecName('local_lib')]: lockedPathPackage },
        lockfileChanged: true,
        downloaded: [toSpecName('json')],
        links: {
          added: [toSpecName('local_lib')],
          replaced: [toSpecName('json')],
          removed: [toSpecName('yaml')],
        },
      }),
      person: `
  ✓ 3 packages   1 downloaded · 1 cached · 1 local
  ✓ Lockfile     written

  Next   b build
`,
      plain: `3 packages  1 downloaded · 1 cached · 1 local
Lockfile    written
Links       1 added · 1 replaced · 1 already in place · 1 removed in .rattlebell/crates
`,
    },
    {
      title: 'one package',
      result: buildSpecInstallResult({
        packages: { [toSpecName('json')]: buildLockedRegistryPackage('json', '1.2.0') },
      }),
      person: `
  ✓ 1 package   1 cached
  ✓ Lockfile    unchanged

  Next   b build
`,
      plain: `1 package  1 cached
Lockfile   unchanged
Links      1 already in place in .rattlebell/crates
`,
    },
    {
      title: 'a project without dependencies',
      result: buildSpecInstallResult({ packages: {} }),
      person: `
  ✓ 0 packages
  ✓ Lockfile   unchanged

  Next   b build
`,
      plain: `0 packages
Lockfile    unchanged
`,
    },
  ])('draw $title', (example) =>
  {
    expect(drawSpecResult(installCommand, example.result)).toEqual({ person: example.person, plain: example.plain });
  });

  it('list the downloaded packages and the links with --verbose alone', () =>
  {
    const result = buildSpecInstallResult({ downloaded: [toSpecName('json')] });

    expect(drawSpecResult(installCommand, result, { isVerbose: true })).toEqual({
      person: `
  ✓ 2 packages   1 downloaded · 1 cached
  ✓ Lockfile     unchanged
  ✓ Links        2 already in place in .rattlebell/crates

  Downloaded
    json   1.2.0

  Next   b build
`,
      plain: `2 packages  1 downloaded · 1 cached
Lockfile    unchanged
Links       2 already in place in .rattlebell/crates

Downloaded:
  json  1.2.0
`,
    });
  });
});
