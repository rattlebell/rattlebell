import { beforeEach, describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { VersionYank } from '@rattlebell/contract/package-document';

import type { UpdateResult } from './update.ts';

import { overridesSchema } from '@rattlebell/contract/manifest';
import { buildSpecVersionAdvisory, specDeprecation } from '@rattlebell/contract/package-document.fixtures';
import {
  buildContradictingRootRanges,
  buildContradictingVersions,
} from '@rattlebell/resolver/contradicting-packages.fixtures';

import '../testing/dependency-command-mocks.ts';

import { emptyCapabilityReview } from '../resolve/capabilities/capability-review.ts';
import { buildSpecUncomparedPackage } from '../resolve/contracts/contract-review.fixtures.ts';
import { getSpecValue } from '../testing/bell-result.ts';
import { specUnreadError } from '../testing/capability-readings.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import {
  buildLockedRegistryPackage,
  buildSpecCommandContext,
  buildSpecHttpDocument,
  buildSpecLockedHttpWithJson,
  buildSpecLockfile,
  buildSpecManifest,
  buildSpecOfflineCommandContext,
  emptyInstallReport,
  publishSpecPackage,
  resetSpecWorld,
  setSpecTarballFault,
  SPEC_PROJECT_FOLDER_PATH,
  specJsonDocument,
  specWorld,
  toSpecName,
  toSpecVersion,
} from '../testing/dependency-commands.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { buildSpecAgedPackageDocument } from '../testing/package-documents.ts';
import { runSpecUpdate } from '../testing/project-updates.ts';
import { updateCommand } from './update.ts';

const runUpdate = (
  names: string[],
  options: { latest?: boolean; dryRun?: boolean; } = {},
): Promise<BellResult<UpdateResult>> =>
{
  return runSpecUpdate({ context: buildSpecCommandContext(), names: names, ...options });
};

const setUpTwoOutdatedDependencies = (): void =>
{
  publishSpecPackage('json', ['1.0.0', '1.2.0', '2.0.0']);
  publishSpecPackage('acme__file_path', ['2.0.0', '2.1.0']);
  specWorld.manifest = buildSpecManifest({ json: '^1.0.0', acme__file_path: '^2.0.0' });
  specWorld.lockfile = buildSpecLockfile({
    acme__file_path: buildLockedRegistryPackage('acme__file_path', '2.0.0'),
    json: buildLockedRegistryPackage('json', '1.0.0'),
  });
};

// Of a registry that serves no contracts.
const buildUncomparedJson = (previousVersion: string, version: string): Pick<UpdateResult, 'contracts' | 'heldBack'> =>
{
  const diffCommand = `bell diff --registry https://r.test json@${previousVersion} json@${version}`;
  const uncompared = buildSpecUncomparedPackage({ name: 'json', previousVersion: previousVersion, version: version }, {
    versionWithoutContracts: toSpecVersion(previousVersion),
    cause: 'not-found',
    reason: `The registry knows no contracts of json ${previousVersion}.`,
    fix: `Run \`${diffCommand}\`, which builds the contracts the registry lacks.`,
  });

  return { contracts: { packages: [{ ...uncompared, diffCommand: diffCommand }] }, heldBack: null };
};

const nothingToCompare: Pick<UpdateResult, 'contracts' | 'heldBack'> = { contracts: { packages: [] }, heldBack: null };

// The spec beside this one covers what the update says of contracts.
const drawWithoutContracts = (updated: UpdateResult): ReturnType<typeof drawSpecResult> =>
{
  return drawSpecResult(updateCommand, { ...updated, ...nothingToCompare });
};

const jsonYank: VersionYank = {
  message: 'Corrupts the cache on Windows; use 1.1.0.',
  yankedAt: '2026-12-01T00:00:00.000Z',
};

const setUpLockedYankedVersion = (): void =>
{
  publishSpecPackage('json', ['1.0.0', '1.1.0', '1.2.0'], { yanks: { '1.2.0': jsonYank } });
  publishSpecPackage('acme__file_path', ['2.0.0', '2.1.0']);
  specWorld.manifest = buildSpecManifest({ json: '^1.0.0', acme__file_path: '^2.0.0' });
  specWorld.lockfile = buildSpecLockfile({
    acme__file_path: buildLockedRegistryPackage('acme__file_path', '2.0.0'),
    json: buildLockedRegistryPackage('json', '1.2.0'),
  });
};

describe('updateCommand', () =>
{
  beforeEach(() =>
  {
    resetSpecWorld();
  });

  it.each([
    { flags: ['--dry-run'], code: 0, checking: false },
    { flags: ['--check'], code: 2, checking: true },
    { flags: ['--dry-run', '--check'], code: 2, checking: true },
  ])('previews a named update with $flags and exits with $code', async ({ flags, code, checking }) =>
  {
    setUpTwoOutdatedDependencies();
    const run = await runSpecBellInContext(buildSpecCommandContext(), ['update', 'json', ...flags, '--json']);

    expect(run.exitStatus).toBe(code);
    expect(JSON.parse(run.stdout)).toMatchObject({
      ok: true,
      result: {
        isDryRun: true,
        checksForChanges: checking,
        wouldChangeLockfile: true,
        changes: [{ name: 'json', tookVersion: '1.2.0' }],
      },
    });
    expect(specWorld.writes).toEqual([]);
    expect(specWorld.tarballFetches).toEqual([]);
    expect(specWorld.reviews).toEqual([]);
    expect(specWorld.linkedProjectFolderPaths).toEqual([]);
  });

  it('finds a range change alone when the lock already holds the latest version', async () =>
  {
    publishSpecPackage('json', ['1.0.0', '2.0.0']);
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '2.0.0') });

    const run = await runSpecBellInContext(buildSpecCommandContext(), ['update', '--latest', '--check', '--plain']);

    expect(run.exitStatus).toBe(2);
    expect(run.stdout).toContain('^1.0.0 → ^2.0.0');
    expect(run.stdout).toContain('unchanged');
    expect(specWorld.writes).toEqual([]);
  });

  it('checks whether an absent lockfile would be created even without a package change', async () =>
  {
    specWorld.manifest = buildSpecManifest({});
    specWorld.lockfile = null;
    const run = await runSpecBellInContext(buildSpecCommandContext(), ['update', '--check', '--json']);

    expect(run.exitStatus).toBe(2);
    expect(JSON.parse(run.stdout)).toMatchObject({ result: { changes: [], wouldChangeLockfile: true } });
    expect(specWorld.writes).toEqual([]);
  });

  it('passes after applying the named update even with another package still behind', async () =>
  {
    setUpTwoOutdatedDependencies();
    getSpecValue(await runUpdate(['json']));
    const before = [...specWorld.writes];
    const run = await runSpecBellInContext(buildSpecOfflineCommandContext(), ['update', 'json', '--check']);

    expect(run.exitStatus).toBe(0);
    expect(run.stdout).toContain('unchanged');
    expect(specWorld.writes).toEqual(before);
  });

  it('distinguishes an unknown package from a pending change', async () =>
  {
    setUpTwoOutdatedDependencies();
    const run = await runSpecBellInContext(buildSpecCommandContext(), ['update', '--check', 'unknown', '--json']);

    expect(run.exitStatus).toBe(1);
    expect(JSON.parse(run.stdout)).toMatchObject({ ok: false, error: { code: 'not-found' } });
    expect(specWorld.writes).toEqual([]);
  });

  it.each([true, false])('previews the same named change with latest set to %s without installing', async (latest) =>
  {
    setUpTwoOutdatedDependencies();
    const planned = getSpecValue(await runUpdate(['json'], { latest: latest, dryRun: true }));

    expect(planned).toMatchObject({
      isDryRun: true,
      lockfileChanged: false,
      wouldChangeLockfile: true,
      capabilities: null,
    });
    expect(specWorld.writes).toEqual([]);
    expect(specWorld.tarballFetches).toEqual([]);
    expect(specWorld.reviews).toEqual([]);
    expect(specWorld.linkedProjectFolderPaths).toEqual([]);
    expect(specWorld.documentReads.toSorted()).toEqual(['acme__file_path', 'json']);
    const shown = drawSpecResult(updateCommand, planned);

    for (const text of [shown.person, shown.plain])
    {
      expect(text).toContain('Dry run');
      expect(text).toContain('would change');
      expect(text).not.toContain('written');
      expect(text).toContain(latest ? '^1.0.0 → ^2.0.0' : '1.0.0 → 1.2.0');
    }

    const applied = getSpecValue(await runUpdate(['json'], { latest: latest }));

    expect(planned.changes).toEqual(applied.changes);
    expect(planned.rangeChanges).toEqual(applied.rangeChanges);
    expect(applied.lockfileChanged).toBe(true);
  });

  it('shows when a dry run would leave the lockfile alone', async () =>
  {
    setUpTwoOutdatedDependencies();
    getSpecValue(await runUpdate([]));
    const before = [...specWorld.writes];
    const result = getSpecValue(await runUpdate([], { dryRun: true }));

    expect(result).toMatchObject({ isDryRun: true, wouldChangeLockfile: false, changes: [] });
    expect(specWorld.writes).toEqual(before);
    expect(drawSpecResult(updateCommand, result).plain).toContain('unchanged');
  });

  it('can preview offline with the documents alone and still needs the archives to apply', async () =>
  {
    setUpTwoOutdatedDependencies();
    const offlineUpdate = { context: buildSpecOfflineCommandContext(), names: ['json'], latest: true };
    const planned = getSpecValue(await runSpecUpdate({ ...offlineUpdate, dryRun: true }));

    expect(planned.rangeChanges).toEqual([{ name: 'json', from: '^1.0.0', to: '^2.0.0' }]);
    const applied = await runSpecUpdate(offlineUpdate);

    expect(applied).toMatchObject({ success: false, error: { code: 'not-stored' } });
    expect(specWorld.writes).toEqual([]);
    expect(specWorld.tarballFetches).toEqual([]);
  });

  it('refuses the same missing name in a dry run before looking for archives', async () =>
  {
    setUpTwoOutdatedDependencies();
    const planned = await runUpdate(['unknown'], { latest: true, dryRun: true });

    expect(planned).toMatchObject({ success: false, error: { code: 'not-found' } });
    expect(specWorld.tarballFetches).toEqual([]);
    expect(specWorld.writes).toEqual([]);
  });

  it('moves only a named range with --latest, showing the edit that also reached the review', async () =>
  {
    setUpTwoOutdatedDependencies();
    const updated = getSpecValue(await runUpdate(['json'], { latest: true }));

    expect(updated.changes).toEqual([{ kind: 'moved', name: 'json', leftVersion: '1.0.0', tookVersion: '2.0.0' }]);
    expect(updated.rangeChanges).toEqual([{ name: 'json', from: '^1.0.0', to: '^2.0.0' }]);
    expect(drawSpecResult(updateCommand, updated).plain).toContain('^1.0.0 → ^2.0.0');
    expect(specWorld.savedManifests).toEqual([buildSpecManifest({ json: '^2.0.0', acme__file_path: '^2.0.0' })]);
    expect(specWorld.reviews[0]?.change.plan.manifest).toEqual(specWorld.savedManifests[0]);
    expect(specWorld.savedLockfiles[0]?.packages).toMatchObject({
      json: { version: '2.0.0' },
      acme__file_path: { version: '2.0.0' },
    });
  });

  it.each([
    { range: '1.0.0', expected: '2.0.0' },
    { range: '=v1.0.0', expected: '2.0.0' },
    { range: '1.0.0+build', expected: '2.0.0' },
    { range: '~1.0.0', expected: '~2.0.0' },
    { range: '>=1.0.0 <2.0.0', expected: '^2.0.0' },
  ])('moves past $range with --latest and preserves a range that already fits', async ({ range, expected }) =>
  {
    setUpTwoOutdatedDependencies();
    specWorld.manifest = buildSpecManifest({ json: range, acme__file_path: '>=2.0.0 <3.0.0' });
    const updated = getSpecValue(await runUpdate([], { latest: true }));

    expect(updated.rangeChanges).toEqual([{ name: 'json', from: range, to: expected }]);
    expect(specWorld.savedManifests[0]?.dependencies).toEqual({ json: expected, acme__file_path: '>=2.0.0 <3.0.0' });
    expect(specWorld.savedLockfiles[0]?.packages).toMatchObject({
      json: { version: '2.0.0' },
      acme__file_path: { version: '2.1.0' },
    });
  });

  it('keeps waivers in their declared ranges and ignores unpublished, yanked and unaccepted upgrades', async () =>
  {
    publishSpecPackage('json', ['1.0.0', '2.0.0', '3.0.0', '4.0.0', '5.0.0'], {
      platforms: { '3.0.0': 'refused' },
      states: { '4.0.0': 'unpublished' },
      yanks: { '5.0.0': jsonYank },
    });
    publishSpecPackage('other', ['1.0.0', '2.0.0']);
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' }, { unsafeDependencies: { other: '^1.0.0' } });
    specWorld.lockfile = buildSpecLockfile({
      json: buildLockedRegistryPackage('json', '1.0.0'),
      other: buildLockedRegistryPackage('other', '1.0.0'),
    });

    const updated = getSpecValue(await runUpdate([], { latest: true }));

    expect(updated.rangeChanges).toEqual([{ name: 'json', from: '^1.0.0', to: '^2.0.0' }]);
    expect(specWorld.savedManifests[0]?.unsafeDependencies).toEqual({ other: '^1.0.0' });
    expect(specWorld.savedLockfiles[0]?.packages).toMatchObject({ other: { version: '1.0.0' } });
  });

  it('does not rewrite a range when the rest of the graph keeps the project within it', async () =>
  {
    publishSpecPackage('json', ['1.0.0', '1.1.0', '2.0.0']);
    specWorld.documents.push(buildSpecHttpDocument([{ json: '1.0.0' }, { json: '1.1.0' }]));
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0', http: '^1.0.0' });
    specWorld.lockfile = buildSpecLockedHttpWithJson('1.0.0');
    const updated = getSpecValue(await runUpdate(['json'], { latest: true }));

    expect(updated.changes).toEqual([{ kind: 'moved', name: 'json', leftVersion: '1.0.0', tookVersion: '1.1.0' }]);
    expect(updated.rangeChanges).toEqual([]);
    expect(specWorld.savedManifests).toEqual([]);
  });

  it('leaves a path and an override in force when updating all packages with --latest', async () =>
  {
    publishSpecPackage('json', ['1.0.0', '1.1.0', '2.0.0']);
    specWorld.manifest = {
      ...buildSpecManifest({ json: '1.0.0', local_lib: { path: '../lib' } }),
      overrides: overridesSchema.parse({ json: '^1.0.0' }),
    };
    specWorld.locals = { [toSpecName('local_lib')]: { manifest: buildSpecManifest({}), path: '../lib' } };
    specWorld.lockfile = buildSpecLockfile({
      json: buildLockedRegistryPackage('json', '1.0.0'),
      local_lib: { source: 'path', path: '../lib', dependencies: [] },
    });

    const updated = getSpecValue(await runUpdate([], { latest: true }));

    expect(updated.rangeChanges).toEqual([]);
    expect(specWorld.savedManifests).toEqual([]);
    expect(specWorld.savedLockfiles[0]?.packages).toMatchObject({
      json: { version: '1.1.0' },
      local_lib: { source: 'path', path: '../lib' },
    });
  });

  it('reports the range the newest version outgrew after settling on the newest one old enough', async () =>
  {
    specWorld.documents.push(buildSpecAgedPackageDocument({
      name: 'json',
      now: buildSpecCommandContext().now(),
      versions: [{ version: '1.0.0' }, { version: '2.0.0' }, { version: '3.0.0', hoursAgo: 1 }],
    }));
    specWorld.manifest = { ...buildSpecManifest({ json: '^1.0.0' }), minimumReleaseAgeHours: 48 };
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.0.0') });
    const updated = getSpecValue(await runUpdate(['json'], { latest: true }));

    expect(updated.rangeChanges).toEqual([{ name: 'json', from: '^1.0.0', to: '^2.0.0' }]);
    expect(updated.releaseAgeExclusion?.versions).toMatchObject([
      { name: 'json', version: '3.0.0', outgrownList: 'dependencies' },
    ]);
    expect(updated.releaseAgeExclusion?.commandsAfterEntries).toEqual([
      'bell add --registry https://r.test json@^3.0.0',
    ]);
  });

  it('keeps the minimum version even in a project with no lockfile', async () =>
  {
    publishSpecPackage('json', ['1.0.0']);
    specWorld.manifest = buildSpecManifest({ json: '^2.0.0' });
    specWorld.lockfile = null;
    const updated = await runUpdate([], { latest: true });

    expect(updated.success).toBe(false);
    expect(specWorld.savedManifests).toEqual([]);
    expect(specWorld.savedLockfiles).toEqual([]);
  });

  it('recomputes the range to write from the manifest of a concurrent edit', async () =>
  {
    setUpTwoOutdatedDependencies();
    specWorld.editDuringDocumentRead = () =>
    {
      specWorld.manifest = buildSpecManifest({ json: '~1.0.0', acme__file_path: '^2.0.0' });
    };

    const updated = getSpecValue(await runUpdate(['json'], { latest: true }));

    expect(updated.rangeChanges).toEqual([{ name: 'json', from: '~1.0.0', to: '~2.0.0' }]);
    expect(specWorld.savedManifests).toEqual([buildSpecManifest({ json: '~2.0.0', acme__file_path: '^2.0.0' })]);
  });

  it('leaves both files alone when the download past a range fails', async () =>
  {
    setUpTwoOutdatedDependencies();
    setSpecTarballFault('json', '2.0.0', 'not-found');

    expect((await runUpdate(['json'], { latest: true })).success).toBe(false);
    expect(specWorld.savedManifests).toEqual([]);
    expect(specWorld.savedLockfiles).toEqual([]);
  });

  it('moves the named package to the newest version its range admits and keeps the lock of the others', async () =>
  {
    setUpTwoOutdatedDependencies();

    const updated = getSpecValue(await runUpdate(['json']));

    expect(updated).toEqual({
      ...emptyInstallReport,
      ...buildUncomparedJson('1.0.0', '1.2.0'),
      capabilities: emptyCapabilityReview,
      changes: [{ kind: 'moved', name: 'json', leftVersion: '1.0.0', tookVersion: '1.2.0' }],
      lockfileChanged: true,
    });
    expect(specWorld.savedLockfiles).toEqual([
      buildSpecLockfile({
        acme__file_path: buildLockedRegistryPackage('acme__file_path', '2.0.0'),
        json: buildLockedRegistryPackage('json', '1.2.0'),
      }),
    ]);
    expect(specWorld.writes).toEqual(['record', 'package', 'package', 'lockfile', 'links']);
    expect(specWorld.linkedProjectFolderPaths).toEqual([SPEC_PROJECT_FOLDER_PATH]);
    expect(drawWithoutContracts(updated).plain).toBe(`Packages  1 changed
Lockfile  written
json  1.0.0 → 1.2.0
`);
  });

  it('moves every package when no name is given, each listed by its display name', async () =>
  {
    setUpTwoOutdatedDependencies();

    const updated = getSpecValue(await runUpdate([]));

    expect(updated.changes).toEqual([
      { kind: 'moved', name: 'acme__file_path', leftVersion: '2.0.0', tookVersion: '2.1.0' },
      { kind: 'moved', name: 'json', leftVersion: '1.0.0', tookVersion: '1.2.0' },
    ]);
    expect(drawWithoutContracts(updated)).toEqual({
      person: `
  ✓ Packages   2 changed
  ✓ Lockfile   written

  @acme/file_path   2.0.0 → 2.1.0
  json              1.0.0 → 1.2.0
`,
      plain: `Packages  2 changed
Lockfile  written
@acme/file_path  2.0.0 → 2.1.0
json             1.0.0 → 1.2.0
`,
    });
  });

  it('reviews what the packages may do between their download and the lockfile, and says it last', async () =>
  {
    setUpTwoOutdatedDependencies();
    const previousLockfile = specWorld.lockfile;
    specWorld.capabilityReview = { gained: [], unread: [{ name: toSpecName('json'), error: specUnreadError }] };

    const updated = getSpecValue(await runUpdate(['json']));

    expect(specWorld.reviews).toMatchObject([{
      commandText: 'bell update',
      change: { previous: { lockfile: previousLockfile }, plan: { lockfile: specWorld.savedLockfiles[0] } },
      writesBefore: ['record', 'package', 'package'],
    }]);
    expect(updated.capabilities).toEqual(specWorld.capabilityReview);
    expect(drawSpecResult(updateCommand, updated).plain).toBe(`Packages  1 changed
Lockfile  written
json  1.0.0 → 1.2.0
warning  Could not compare the contracts of 1 package
  json 1.0.0 → 1.2.0: The registry knows no contracts of json 1.0.0.
  Fix: Run \`bell diff --registry https://r.test json@1.0.0 json@1.2.0\`, which builds the contracts the registry lacks.
warning  Could not read what 1 package may do
  json: The compiler ended early.
  Fix: Run \`bell capabilities\` again.
`);
  });

  it.each([
    { title: 'the project stays as it was', edit: null },
    {
      title: 'the project is edited meanwhile',
      edit: () =>
      {
        specWorld.manifest = { ...specWorld.manifest, description: 'Edited while the review ran.' };
      },
    },
  ])('fails and writes no file of the project where the review fails and $title', async ({ edit }) =>
  {
    setUpTwoOutdatedDependencies();
    specWorld.capabilityReviewFailure = specUnreadError;
    specWorld.editDuringReview = edit;

    expect(await runUpdate([])).toEqual({ success: false, error: specUnreadError });
    expect(specWorld.reviews).toHaveLength(1);
    expect(specWorld.savedManifests).toEqual([]);
    expect(specWorld.savedLockfiles).toEqual([]);
    expect(specWorld.savedLinks).toEqual([]);
  });

  it('moves a dependency of the named package with the newer version that needs it', async () =>
  {
    publishSpecPackage('http', ['1.0.0', '1.1.0'], {
      dependencies: { '1.0.0': { json: '^1.0.0' }, '1.1.0': { json: '^1.2.0' } },
    });
    publishSpecPackage('json', ['1.0.0', '1.2.0']);
    specWorld.manifest = buildSpecManifest({ http: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({
      http: buildLockedRegistryPackage('http', '1.0.0', ['json']),
      json: buildLockedRegistryPackage('json', '1.0.0'),
    });

    const updated = getSpecValue(await runUpdate(['http']));

    expect(updated.changes).toEqual([
      { kind: 'moved', name: 'http', leftVersion: '1.0.0', tookVersion: '1.1.0' },
      { kind: 'moved', name: 'json', leftVersion: '1.0.0', tookVersion: '1.2.0' },
    ]);
  });

  it('reports a dependency the update brings in as added and one it drops as removed', async () =>
  {
    publishSpecPackage('http', ['1.0.0', '1.1.0'], {
      dependencies: { '1.0.0': { yaml: '^0.3.0' }, '1.1.0': { json: '^1.0.0' } },
    });
    publishSpecPackage('json', ['1.2.0']);
    publishSpecPackage('yaml', ['0.3.0']);
    specWorld.manifest = buildSpecManifest({ http: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({
      http: buildLockedRegistryPackage('http', '1.0.0', ['yaml']),
      yaml: buildLockedRegistryPackage('yaml', '0.3.0'),
    });

    const planned = getSpecValue(await runUpdate(['http'], { dryRun: true }));
    const shown = drawSpecResult(updateCommand, planned).plain;
    expect(shown).toContain('would add 1.2.0');
    expect(shown).toContain('would remove 0.3.0');
    expect(specWorld.writes).toEqual([]);

    const updated = getSpecValue(await runUpdate(['http']));

    expect(planned.changes).toEqual(updated.changes);
    expect(updated.changes).toEqual([
      { kind: 'moved', name: 'http', leftVersion: '1.0.0', tookVersion: '1.1.0' },
      { kind: 'added', name: 'json', tookVersion: '1.2.0' },
      { kind: 'removed', name: 'yaml', leftVersion: '0.3.0' },
    ]);
    expect(drawWithoutContracts(updated).person).toBe(`
  ✓ Packages   3 changed
  ✓ Lockfile   written

  http   1.0.0 → 1.1.0
  json   added 1.2.0, a new dependency
  yaml   removed 0.3.0, which no package needs any more
`);
  });

  it('reports that no package moved and writes no lockfile when every lock is the newest already', async () =>
  {
    publishSpecPackage('json', ['1.0.0', '1.2.0']);
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.2.0') });

    const updated = getSpecValue(await runUpdate([]));

    expect(updated).toEqual({
      ...emptyInstallReport,
      ...nothingToCompare,
      capabilities: emptyCapabilityReview,
      changes: [],
      lockfileChanged: false,
    });
    expect(specWorld.savedLockfiles).toEqual([]);
    expect(drawSpecResult(updateCommand, updated)).toEqual({
      person: `
  ✓ Packages   none moved
  ✓ Lockfile   unchanged
`,
      plain: `Packages  none moved
Lockfile  unchanged
`,
    });
  });

  it('resolves like a first install when no name is given and the project has no lockfile', async () =>
  {
    publishSpecPackage('json', ['1.0.0', '1.2.0']);
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });

    const updated = getSpecValue(await runUpdate([]));

    expect(updated).toEqual({
      ...emptyInstallReport,
      ...nothingToCompare,
      capabilities: emptyCapabilityReview,
      changes: [{ kind: 'added', name: 'json', tookVersion: '1.2.0' }],
      lockfileChanged: true,
    });
  });

  it('moves a named package off its yanked lock to the newest version that is not yanked, also an older one, and names the yanked one as passed over', async () =>
  {
    setUpLockedYankedVersion();

    const updated = getSpecValue(await runUpdate(['json']));

    expect(updated).toEqual({
      ...emptyInstallReport,
      ...buildUncomparedJson('1.2.0', '1.1.0'),
      capabilities: emptyCapabilityReview,
      changes: [{ kind: 'moved', name: 'json', leftVersion: '1.2.0', tookVersion: '1.1.0' }],
      lockfileChanged: true,
      passedOver: [{ name: 'json', version: '1.1.0', passedOver: [{ version: '1.2.0', reason: { kind: 'yanked' } }] }],
    });
  });

  it('moves a named package to the newest version the platform accepted and names the newer one it passed over', async () =>
  {
    publishSpecPackage('json', ['1.0.0', '1.1.0', '1.2.0'], {
      platforms: { '1.0.0': 'accepted', '1.1.0': 'accepted', '1.2.0': 'pending' },
    });
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.0.0') });

    const updated = getSpecValue(await runUpdate(['json']));

    expect(updated.changes).toEqual([{ kind: 'moved', name: 'json', leftVersion: '1.0.0', tookVersion: '1.1.0' }]);
    expect(updated.platform).toEqual(emptyInstallReport.platform);
    expect(drawWithoutContracts(updated).person).toBe(`
  ✓ Packages   1 changed
  ✓ Lockfile   written

  json   1.0.0 → 1.1.0

  ▲ Passed over versions of 1 package
    took json 1.1.0, passed over 1.2.0 (its check at the platform still runs)
`);
  });

  it('leaves a named package of failedProofDependencies at the version of its entry, though a newer one is accepted', async () =>
  {
    publishSpecPackage('json', ['1.0.0', '1.1.0'], { platforms: { '1.0.0': 'refused', '1.1.0': 'accepted' } });
    specWorld.manifest = buildSpecManifest({}, { failedProofDependencies: { json: '1.0.0' } });
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.0.0') });

    const updated = getSpecValue(await runUpdate(['json']));

    expect(updated.changes).toEqual([]);
    expect(specWorld.savedLockfiles).toEqual([]);
    expect(specWorld.savedManifests).toEqual([]);
  });

  it('names the newer version of a named package that the package above it holds back, and changes nothing', async () =>
  {
    specWorld.documents.push(buildSpecHttpDocument([{ json: '1.0.0' }]), specJsonDocument);
    specWorld.manifest = buildSpecManifest({ http: '^1.0.0' });
    specWorld.lockfile = buildSpecLockedHttpWithJson('1.0.0');

    const updated = getSpecValue(await runUpdate(['json']));

    expect(updated).toEqual({
      ...emptyInstallReport,
      ...nothingToCompare,
      capabilities: emptyCapabilityReview,
      changes: [],
      lockfileChanged: false,
      passedOver: [{
        name: 'json',
        version: '1.0.0',
        passedOver: [{
          version: '1.1.0',
          reason: {
            kind: 'combination-missing',
            holder: { name: 'http', version: '1.0.0' },
            acceptedWith: [{ json: '1.0.0' }],
          },
        }],
      }],
    });
    expect(specWorld.savedLockfiles).toEqual([]);
    expect(drawSpecResult(updateCommand, updated).plain).toBe(`Packages  none moved
Lockfile  unchanged
warning  Passed over versions of 1 package
  took json 1.0.0, passed over 1.1.0 (the platform accepted http 1.0.0 only with json 1.0.0)
`);
  });

  it('names no newer version the platform has not checked yet of a named package that did not move', async () =>
  {
    publishSpecPackage('json', ['1.0.0', '1.1.0'], { platforms: { '1.1.0': 'pending' } });
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.0.0') });

    const updated = getSpecValue(await runUpdate(['json']));

    expect(updated).toMatchObject({ changes: [], lockfileChanged: false, passedOver: [] });
  });

  it('reports a package it leaves locked at a yanked version, in the result and to its reader', async () =>
  {
    setUpLockedYankedVersion();

    const updated = getSpecValue(await runUpdate(['acme__file_path']));

    expect(updated.changes).toEqual([
      { kind: 'moved', name: 'acme__file_path', leftVersion: '2.0.0', tookVersion: '2.1.0' },
    ]);
    expect(updated.yanks).toEqual({ yanked: [{ name: 'json', version: '1.2.0', yank: jsonYank }], unchecked: [] });
    expect(drawWithoutContracts(updated).plain).toBe(`Packages  1 changed
Lockfile  written
@acme/file_path  2.0.0 → 2.1.0
warning  Yanked, but still locked: 1 package
  json 1.2.0: Corrupts the cache on Windows; use 1.1.0.
  A locked version stays installed, but a new resolution does not take it
`);
  });

  it('keeps a named package at its yanked lock when its range admits no other version, and reports it', async () =>
  {
    setUpLockedYankedVersion();
    specWorld.manifest = buildSpecManifest({ json: '^1.2.0', acme__file_path: '^2.0.0' });

    const updated = getSpecValue(await runUpdate(['json']));

    expect(updated).toEqual({
      ...emptyInstallReport,
      ...nothingToCompare,
      capabilities: emptyCapabilityReview,
      changes: [],
      lockfileChanged: false,
      yanks: { yanked: [{ name: 'json', version: '1.2.0', yank: jsonYank }], unchecked: [] },
    });
    expect(specWorld.savedLockfiles).toEqual([]);
  });

  it('moves a package to a deprecated version, and reports it in the result and to its reader', async () =>
  {
    publishSpecPackage('json', ['1.0.0', '1.2.0'], { deprecations: { '1.2.0': specDeprecation } });
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.0.0') });

    const updated = getSpecValue(await runUpdate([]));

    expect(updated).toEqual({
      ...emptyInstallReport,
      ...buildUncomparedJson('1.0.0', '1.2.0'),
      capabilities: emptyCapabilityReview,
      changes: [{ kind: 'moved', name: 'json', leftVersion: '1.0.0', tookVersion: '1.2.0' }],
      lockfileChanged: true,
      deprecated: [{ name: 'json', version: '1.2.0', deprecation: specDeprecation }],
    });
    expect(drawWithoutContracts(updated).plain).toBe(`Packages  1 changed
Lockfile  written
json  1.0.0 → 1.2.0
warning  Deprecated: 1 package
  json 1.2.0, succeeded by @acme/fetch: No longer maintained.
  A deprecated version still installs as before
`);
  });

  it('moves a package to a version an advisory reaches, and reports it in the result and to its reader', async () =>
  {
    const advisory = buildSpecVersionAdvisory();

    publishSpecPackage('json', ['1.0.0', '1.2.0'], { advisories: { '1.2.0': [advisory] } });
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.0.0') });

    const updated = getSpecValue(await runUpdate([]));

    expect(updated).toEqual({
      ...emptyInstallReport,
      ...buildUncomparedJson('1.0.0', '1.2.0'),
      capabilities: emptyCapabilityReview,
      changes: [{ kind: 'moved', name: 'json', leftVersion: '1.0.0', tookVersion: '1.2.0' }],
      lockfileChanged: true,
      advisories: {
        affected: [{ name: 'json', version: '1.2.0', advisory: advisory }],
        unserved: [],
        fixCommand: 'bell audit --fix --registry https://r.test',
      },
    });
    expect(drawSpecResult(updateCommand, updated).plain).toContain(`
warning  Reached by a security advisory: 1 package
  json 1.2.0: RATTLEBELL-2026-0001 (high), fixed in 1.4.2: A crafted path escapes the folder it is joined to.
`);
  });

  it('moves every other package when no name is given and one range admits only its yanked lock', async () =>
  {
    setUpLockedYankedVersion();
    specWorld.manifest = buildSpecManifest({ json: '^1.2.0', acme__file_path: '^2.0.0' });

    const updated = getSpecValue(await runUpdate([]));

    expect(updated.changes).toEqual([
      { kind: 'moved', name: 'acme__file_path', leftVersion: '2.0.0', tookVersion: '2.1.0' },
    ]);
    expect(updated.yanks).toEqual({ yanked: [{ name: 'json', version: '1.2.0', yank: jsonYank }], unchecked: [] });
    expect(specWorld.savedLockfiles).toEqual([
      buildSpecLockfile({
        acme__file_path: buildLockedRegistryPackage('acme__file_path', '2.1.0'),
        json: buildLockedRegistryPackage('json', '1.2.0'),
      }),
    ]);
  });

  it('lists no change for a name the lock held from the registry and the project now asks for by path', async () =>
  {
    publishSpecPackage('x', ['1.0.0']);
    specWorld.manifest = buildSpecManifest({ x: { path: '../x' } });
    specWorld.locals = { [toSpecName('x')]: { manifest: buildSpecManifest({}), path: '../x' } };
    specWorld.lockfile = buildSpecLockfile({ x: buildLockedRegistryPackage('x', '1.0.0') });

    const updated = getSpecValue(await runUpdate([]));

    expect(updated.changes).toEqual([]);
    expect(drawSpecResult(updateCommand, updated).plain).toBe('Packages  none moved\nLockfile  written\n');
  });

  it('lists no change for a name the lock held as a path and the project now asks for from the registry', async () =>
  {
    publishSpecPackage('x', ['1.0.0']);
    specWorld.manifest = buildSpecManifest({ x: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({ x: { source: 'path', path: '../x', dependencies: [] } });

    const updated = getSpecValue(await runUpdate([]));

    expect(updated.changes).toEqual([]);
    expect(drawSpecResult(updateCommand, updated).plain).toBe('Packages  none moved\nLockfile  written\n');
  });

  it.each([
    { label: 'a name the lockfile does not lock', name: 'yaml' },
    { label: 'a path dependency', name: 'local_lib' },
  ])('answers not-found for $label and writes nothing', async (example) =>
  {
    setUpTwoOutdatedDependencies();
    specWorld.manifest = buildSpecManifest({
      json: '^1.0.0',
      acme__file_path: '^2.0.0',
      local_lib: { path: '../lib' },
    });
    specWorld.locals = { [toSpecName('local_lib')]: { manifest: buildSpecManifest({}), path: '../lib' } };
    specWorld.lockfile = buildSpecLockfile({
      acme__file_path: buildLockedRegistryPackage('acme__file_path', '2.0.0'),
      json: buildLockedRegistryPackage('json', '1.0.0'),
      local_lib: { source: 'path', path: '../lib', dependencies: [] },
    });

    const updated = await runUpdate([example.name]);

    expect(updated).toMatchObject({ success: false, error: { code: 'not-found' } });
    expect(updated.success ? null : updated.error.message).toContain(example.name);
    expect(updated.success ? null : updated.error.fix).toContain('@acme/file_path, json');
    expect(specWorld.writes).toEqual([]);
  });

  it('answers not-found for a name while the project has no lockfile, naming bell install', async () =>
  {
    publishSpecPackage('json', ['1.0.0']);
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });

    const updated = await runUpdate(['json']);

    expect(updated).toMatchObject({ success: false, error: { code: 'not-found' } });
    expect(updated.success ? null : updated.error.fix).toContain('bell install');
    expect(specWorld.writes).toEqual([]);
  });

  it('answers invalid-request for a name given twice', async () =>
  {
    setUpTwoOutdatedDependencies();

    const updated = await runUpdate(['json', 'json']);

    expect(updated).toMatchObject({ success: false, error: { code: 'invalid-request' } });
    expect(specWorld.writes).toEqual([]);
  });

  it('writes the lockfile with CI set, which freezes only an install', async () =>
  {
    setUpTwoOutdatedDependencies();

    const updated = getSpecValue(
      await runSpecUpdate({ context: buildSpecCommandContext({ CI: 'true' }), names: ['json'] }),
    );

    expect(updated.lockfileChanged).toBe(true);
    expect(specWorld.savedLockfiles).toHaveLength(1);
  });

  it('passes on a resolution that fails and writes nothing', async () =>
  {
    setUpTwoOutdatedDependencies();
    specWorld.manifest = buildSpecManifest({ json: '^3.0.0', acme__file_path: '^2.0.0' });

    const updated = await runUpdate(['json']);

    expect(updated).toMatchObject({ success: false, error: { code: 'version-unsatisfied' } });
    expect(specWorld.writes).toEqual([]);
  });

  it('passes on a search that gave up and writes nothing', async () =>
  {
    Object.entries(buildContradictingVersions(20)).forEach(([name, versions]) =>
    {
      const dependencies = Object.fromEntries(versions.map((version) => [version.version, version.dependencies]));

      publishSpecPackage(name, Object.keys(dependencies), { dependencies: dependencies });
    });
    specWorld.manifest = buildSpecManifest(buildContradictingRootRanges(20));

    const updated = await runUpdate([]);

    expect(updated).toMatchObject({ success: false, error: { code: 'resolution-gave-up' } });
    expect(updated.success ? null : updated.error.message).toMatch(/contradicted each other: p\d+, /u);
    expect(specWorld.writes).toEqual([]);
  }, 30_000);

  it('resolves for an edit of the manifest of a path dependency made while it resolves', async () =>
  {
    publishSpecPackage('json', ['1.0.0']);
    publishSpecPackage('yaml', ['0.3.0']);
    specWorld.manifest = buildSpecManifest({ x: { path: '../x' } });
    specWorld.locals = { [toSpecName('x')]: { manifest: buildSpecManifest({ json: '^1.0.0' }), path: '../x' } };
    specWorld.editDuringDocumentRead = () =>
    {
      specWorld.locals = { [toSpecName('x')]: { manifest: buildSpecManifest({ yaml: '^0.3.0' }), path: '../x' } };
    };

    getSpecValue(await runUpdate([]));

    expect(specWorld.savedLockfiles).toEqual([
      buildSpecLockfile({
        x: { source: 'path', path: '../x', dependencies: [toSpecName('yaml')] },
        yaml: buildLockedRegistryPackage('yaml', '0.3.0'),
      }),
    ]);
  });
});
