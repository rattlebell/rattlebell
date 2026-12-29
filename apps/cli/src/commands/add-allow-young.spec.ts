import { parseArgs } from 'node:util';

import { beforeEach, describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { SpecPlatform } from '@rattlebell/contract/package-document.fixtures';

import type { SpecAgedVersion } from '../testing/package-documents.ts';
import type { AddResult } from './add.ts';

import { overridesSchema } from '@rattlebell/contract/manifest';
import { listPackageEntries } from '@rattlebell/contract/names';
import { buildSpecAcceptedCheck } from '@rattlebell/contract/package-document.fixtures';

import '../testing/dependency-command-mocks.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  buildLockedRegistryPackage,
  buildSpecCommandContext,
  buildSpecHttpDocument,
  buildSpecLockfile,
  buildSpecManifest,
  buildSpecPinnedManifest,
  resetSpecWorld,
  setSpecTarballFault,
  specJsonDocument,
  specWorld,
  toSpecName,
} from '../testing/dependency-commands.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { buildFinishedDetail, FILE_PATH_VERSION, runFailedProofAdd } from '../testing/failed-proof-adds.ts';
import { buildSpecAgedPackageDocument } from '../testing/package-documents.ts';
import { runSpecAdd } from '../testing/project-adds.ts';
import { addCommand } from './add.ts';
import { installCommand } from './install.ts';
import { updateCommand } from './update.ts';

const YOUNG_HOURS_AGO = 5;

const YOUNG_END_TEXT = '2026-01-03T19:00:00.000Z, in 3 days';

// The real resolver runs here, which add.spec.ts replaces.
const runAdd = (
  positionals: string[],
  options: { allowsYoung?: boolean; isUnsafe?: boolean; } = {},
): Promise<BellResult<AddResult>> =>
{
  return runSpecAdd({
    context: buildSpecCommandContext(),
    positionals: positionals,
    allowsYoung: options.allowsYoung ?? true,
    isUnsafe: options.isUnsafe ?? false,
  });
};

// Runs a call bell suggested as a shell would, for arguments no shell needs quoted.
const runSuggestedAdd = (command: string): Promise<BellResult<AddResult>> =>
{
  const { positionals, values } = parseArgs({
    args: command.split(' ').slice(2),
    allowPositionals: true,
    options: { 'allow-young': { type: 'boolean' }, 'unsafe': { type: 'boolean' }, 'registry': { type: 'string' } },
  });

  return runAdd(positionals, { allowsYoung: values['allow-young'] === true, isUnsafe: values.unsafe === true });
};

const publishAged = (name: string, versions: SpecAgedVersion[]): void =>
{
  specWorld.documents.push(
    buildSpecAgedPackageDocument({ name: name, now: buildSpecCommandContext().now(), versions: versions }),
  );
};

// 1.0.0 is old enough, 1.1.0 is not.
const publishWithYoung = (name: string): void =>
{
  publishAged(name, [{ version: '1.0.0' }, { version: '1.1.0', hoursAgo: YOUNG_HOURS_AGO }]);
};

// 1.1.0 needs the young acme__bytes 1.1.0.
const publishTls = (hoursAgo: number | undefined): void =>
{
  const newest: SpecAgedVersion = {
    version: '1.1.0',
    dependencies: { acme__bytes: '^1.0.0' },
    platform: [buildSpecAcceptedCheck([{ acme__bytes: '1.1.0' }])],
  };

  publishAged('acme__tls', [
    { version: '1.0.0' },
    hoursAgo === undefined ? newest : { ...newest, hoursAgo: hoursAgo },
  ]);
  publishWithYoung('acme__bytes');
};

const listLockedVersions = (): Record<string, string> =>
{
  const entries = listPackageEntries(specWorld.lockfile?.packages ?? {});

  return Object.fromEntries(entries.map(([name, entry]) => [name, entry.source === 'registry' ? entry.version : '']));
};

describe('addCommand with --allow-young', () =>
{
  beforeEach(() =>
  {
    resetSpecWorld();
  });

  it('writes the entry of a young package, locks and links its version, and names the entry', async () =>
  {
    publishWithYoung('json');

    const added = getSpecValue(await runAdd(['json']));

    expect(added).toMatchObject({
      added: [{ name: 'json', range: '^1.1.0' }],
      addedReleaseAgeExclusions: ['json'],
      install: { downloaded: ['json'], releaseAgeExclusion: null },
    });
    expect(specWorld.savedManifests).toEqual([
      { ...buildSpecManifest({ json: '^1.1.0' }), minimumReleaseAgeExclude: ['json'] },
    ]);
    expect(specWorld.savedLockfiles).toEqual([
      buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.1.0') }),
    ]);
    expect(Object.keys(specWorld.savedLinks[0] ?? {})).toEqual(['json']);
    expect(drawSpecResult(addCommand, added).plain.split('\n').slice(0, 2)).toEqual([
      'Added json   ^1.1.0, locked at 1.1.0',
      'Release age  added "json" to minimumReleaseAgeExclude in rattlebell.json',
    ]);
  });

  it.each<{ title: string; publish: () => void; positionals: string[]; entries: string[]; }>([
    {
      title: 'the scope for two named packages of one',
      publish: () =>
      {
        publishWithYoung('acme__http');
        publishWithYoung('acme__json');
      },
      positionals: ['acme__http', 'acme__json'],
      entries: ['acme__*'],
    },
    {
      title: 'the scope for a package and a young one of its scope below it',
      publish: () =>
      {
        publishTls(YOUNG_HOURS_AGO);
      },
      positionals: ['acme__tls'],
      entries: ['acme__*'],
    },
    {
      title: 'the package below alone, where only that one is young',
      publish: () =>
      {
        publishTls(undefined);
      },
      positionals: ['acme__tls'],
      entries: ['acme__bytes'],
    },
  ])('writes $title', async ({ publish, positionals, entries }) =>
  {
    publish();

    const added = getSpecValue(await runAdd(positionals));

    expect(added.addedReleaseAgeExclusions).toEqual(entries);
    expect(specWorld.manifest.minimumReleaseAgeExclude).toEqual(entries);
    expect(new Set(Object.values(listLockedVersions()))).toEqual(new Set(['1.1.0']));
  });

  it('leaves an entry that stands as it is, and writes a further one behind it', async () =>
  {
    publishWithYoung('json');
    publishWithYoung('yaml');
    specWorld.manifest = { ...specWorld.manifest, minimumReleaseAgeExclude: [toSpecName('json')] };

    expect(getSpecValue(await runAdd(['json'])).addedReleaseAgeExclusions).toEqual([]);
    expect(specWorld.manifest.minimumReleaseAgeExclude).toEqual(['json']);
    expect(getSpecValue(await runAdd(['yaml'])).addedReleaseAgeExclusions).toEqual(['yaml']);
    expect(specWorld.manifest.minimumReleaseAgeExclude).toEqual(['json', 'yaml']);
  });

  it.each([
    { title: 'without a lock', lockedVersion: null },
    { title: 'beside an older lock', lockedVersion: '1.0.0' },
  ])(
    'does what bell add does where nothing is too young, $title',
    async ({ lockedVersion }) =>
    {
      const runFromStart = async (allowsYoung: boolean): Promise<unknown> =>
      {
        resetSpecWorld();
        publishAged('json', [{ version: '1.0.0' }, { version: '1.1.0' }]);

        if (lockedVersion !== null)
        {
          specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
          specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', lockedVersion) });
        }

        const added = getSpecValue(await runAdd(['json'], { allowsYoung: allowsYoung }));

        return { added: added, manifest: specWorld.manifest, lockfile: specWorld.lockfile };
      };

      const withOption = await runFromStart(true);

      expect(listLockedVersions()).toEqual({ json: lockedVersion ?? '1.1.0' });
      expect(withOption).toMatchObject({ added: { addedReleaseAgeExclusions: [] } });
      expect(withOption).toEqual(await runFromStart(false));
    },
  );

  it('leaves a named package that needs no young version at its lock', async () =>
  {
    publishWithYoung('json');
    publishAged('yaml', [{ version: '1.0.0' }, { version: '1.1.0' }]);
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0', yaml: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({
      json: buildLockedRegistryPackage('json', '1.0.0'),
      yaml: buildLockedRegistryPackage('yaml', '1.0.0'),
    });

    const added = getSpecValue(await runAdd(['json', 'yaml']));

    expect(added.addedReleaseAgeExclusions).toEqual(['json']);
    expect(listLockedVersions()).toEqual({ json: '1.1.0', yaml: '1.0.0' });
  });

  it('moves a named package off its lock to a young version its entry admits already', async () =>
  {
    publishWithYoung('json');
    specWorld.manifest = { ...buildSpecManifest({ json: '^1.0.0' }), minimumReleaseAgeExclude: [toSpecName('json')] };
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.0.0') });

    const added = getSpecValue(await runAdd(['json']));

    expect(added.addedReleaseAgeExclusions).toEqual([]);
    expect(listLockedVersions()).toEqual({ json: '1.1.0' });
  });

  it('leaves nothing to an install without the option', async () =>
  {
    publishTls(YOUNG_HOURS_AGO);
    getSpecValue(await runAdd(['acme__tls']));

    const { lockfile, manifest } = specWorld;
    const installed = await installCommand.run(
      { options: { 'frozen-lockfile': null }, positionals: [] },
      buildSpecCommandContext(),
    );

    expect(installed).toMatchObject({ success: true, value: { lockfileChanged: false, downloaded: [] } });
    expect([specWorld.manifest, specWorld.lockfile]).toEqual([manifest, lockfile]);
  });

  it.each<{ title: string; newest: Partial<SpecAgedVersion>; isUnsafe?: boolean; code: string; text: string; }>([
    {
      title: 'yanked',
      newest: { yank: { message: 'It leaks.', yankedAt: '2025-12-31T21:00:00.000Z' } },
      code: 'version-yanked',
      text: 'is yanked: 1.0.0 ',
    },
    {
      title: 'refused',
      newest: { platform: 'refused' },
      code: 'version-not-accepted',
      text: '`bell add --allow-young --registry https://r.test json@1.0.0 --allow-failed-proof`.',
    },
    {
      title: 'pending',
      newest: { platform: 'pending' },
      code: 'version-not-accepted',
      text: '`bell add --allow-young --registry https://r.test json --unsafe`.',
    },
    {
      title: 'refused, also beside --unsafe,',
      newest: { platform: 'refused' },
      isUnsafe: true,
      code: 'version-not-accepted',
      text: '`bell add --allow-young --registry https://r.test json@1.0.0 --allow-failed-proof`.',
    },
  ])('leaves out a young version that is $title and names no wait', async ({ newest, isUnsafe, code, text }) =>
  {
    publishAged('json', [{ version: '1.0.0', hoursAgo: YOUNG_HOURS_AGO, ...newest }]);

    const error = getSpecError(await runAdd(['json'], { isUnsafe: isUnsafe ?? false }));

    expect(error.code).toBe(code);
    expect(error.message).toContain(text);
    expect(`${error.message} ${error.fix}`).not.toMatch(/minimum ?release ?age|2026-01-03/iu);
    expect(specWorld.writes).toEqual([]);
  });

  it('keeps the option in the waiver of a package no accepted combination fits', async () =>
  {
    specWorld.documents.push(buildSpecHttpDocument([{ json: '1.0.0' }]), specJsonDocument);
    specWorld.manifest = buildSpecManifest({ json: '^1.1.0' });

    const error = getSpecError(await runAdd(['http']));

    expect(error.message).toContain('`bell add --allow-young --registry https://r.test http --unsafe`.');
  });

  it('takes a young version whose check still runs with --unsafe, and writes its entry', async () =>
  {
    publishAged('json', [{ version: '1.0.0', hoursAgo: YOUNG_HOURS_AGO, platform: 'pending' }]);

    const added = getSpecValue(await runAdd(['json'], { isUnsafe: true }));

    expect(added.addedReleaseAgeExclusions).toEqual(['json']);
    expect(specWorld.manifest).toMatchObject({
      unsafeDependencies: { json: '^1.0.0' },
      minimumReleaseAgeExclude: ['json'],
    });
  });

  it('leaves rattlebell.json as it was after a failed download', async () =>
  {
    publishWithYoung('json');
    setSpecTarballFault('json', '1.1.0', 'not-found');

    expect(await runAdd(['json'])).toMatchObject({ success: false, error: { code: 'not-found' } });
    expect([specWorld.savedManifests, specWorld.savedLockfiles, specWorld.savedLinks]).toEqual([[], [], []]);
  });

  it.each([
    { title: 'its entries behind those of the edit', edited: 'yaml', after: ['yaml', 'json'], added: ['json'] },
    { title: 'no entry the edit wrote', edited: 'json', after: ['json'], added: [] },
  ])('adds to a manifest edited meanwhile $title', async ({ edited, after, added }) =>
  {
    publishWithYoung('json');
    specWorld.editDuringDocumentRead = () =>
    {
      specWorld.manifest = {
        ...specWorld.manifest,
        description: 'Edited while the command resolved.',
        minimumReleaseAgeExclude: [toSpecName(edited)],
      };
    };

    expect(getSpecValue(await runAdd(['json'])).addedReleaseAgeExclusions).toEqual(added);
    expect(specWorld.manifest).toMatchObject({
      description: 'Edited while the command resolved.',
      dependencies: { json: '^1.1.0' },
      minimumReleaseAgeExclude: after,
    });
  });
});

describe('addCommand without --allow-young', () =>
{
  beforeEach(() =>
  {
    resetSpecWorld();
  });

  it.each([
    { title: 'the ranges', isUnsafe: false, flag: '' },
    { title: 'the ranges and --unsafe', isUnsafe: true, flag: ' --unsafe' },
  ])('names the wait, then the whole call with $title and the registry', async ({ isUnsafe, flag }) =>
  {
    publishWithYoung('json');
    publishAged('yaml', [{ version: '1.0.0' }]);

    const error = getSpecError(await runAdd(['json@^1.1.0', 'yaml'], { allowsYoung: false, isUnsafe: isUnsafe }));

    expect(error).toMatchObject({
      code: 'release-age-unmet',
      fix:
        `Run the command again after ${YOUNG_END_TEXT}. Or do not wait: run \`bell add --allow-young --registry https://r.test json@^1.1.0 yaml${flag}\`. It adds "json" to minimumReleaseAgeExclude in rattlebell.json.`,
    });
    expect(specWorld.writes).toEqual([]);
  });

  const setUpOverride = (manifest: ProjectManifest): void =>
  {
    publishWithYoung('json');
    specWorld.manifest = { ...manifest, overrides: overridesSchema.parse({ json: '^1.0.0' }) };
  };

  // Each starts without a lockfile, so an install takes the older versions and names the young ones.
  it.each<{ title: string; setUp: () => void; locked: Record<string, string>; }>([
    {
      title: 'inside the declared range',
      setUp: () =>
      {
        publishWithYoung('json');
        specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
      },
      locked: { json: '1.1.0' },
    },
    {
      title: 'of two lists',
      setUp: () =>
      {
        publishWithYoung('json');
        publishWithYoung('yaml');
        specWorld.manifest = buildSpecManifest({ json: '^1.0.0' }, { unsafeDependencies: { yaml: '^1.0.0' } });
      },
      locked: { json: '1.1.0', yaml: '1.1.0' },
    },
    {
      title: 'of two lists that share the entry of their scope',
      setUp: () =>
      {
        publishTls(YOUNG_HOURS_AGO);
        specWorld.manifest = buildSpecManifest(
          { acme__tls: '^1.0.0' },
          { unsafeDependencies: { acme__bytes: '^1.0.0' } },
        );
      },
      locked: { acme__bytes: '1.1.0', acme__tls: '1.1.0' },
    },
    {
      title: 'below a package that is old enough itself',
      setUp: () =>
      {
        publishTls(undefined);
        specWorld.manifest = buildSpecManifest({ acme__tls: '^1.0.0' });
      },
      locked: { acme__bytes: '1.1.0', acme__tls: '1.1.0' },
    },
    {
      title: 'under an override',
      setUp: () =>
      {
        setUpOverride(buildSpecManifest({ json: '^3.0.0' }));
      },
      locked: { json: '1.1.0' },
    },
    {
      title: 'under an override of a package in failedProofDependencies',
      setUp: () =>
      {
        setUpOverride(buildSpecManifest({}, { failedProofDependencies: { json: '1.0.0' } }));
      },
      locked: { json: '1.1.0' },
    },
  ])('suggests calls after an install that take a young version $title', async ({ setUp, locked }) =>
  {
    setUp();

    const installed = getSpecValue(
      await installCommand.run(
        { options: { 'frozen-lockfile': null }, positionals: [] },
        buildSpecCommandContext(),
      ),
    );

    expect(new Set(Object.values(listLockedVersions()))).toEqual(new Set(['1.0.0']));

    const commands = installed.releaseAgeExclusion?.addCommands ?? [];

    expect(commands).not.toEqual([]);

    for (const command of commands)
    {
      getSpecValue(await runSuggestedAdd(command));
    }

    expect(listLockedVersions()).toEqual(locked);
  });

  // The young zip 1.1.0 admits http 1.1.0, which is old enough and takes any json.
  it('suggests no calls where the one of a list moves its old enough package only beside the other list', async () =>
  {
    const httpFields = {
      dependencies: { json: '^1.0.0' },
      platform: [buildSpecAcceptedCheck([{ json: '1.0.0' }, { json: '1.1.0' }])],
    };

    publishWithYoung('json');
    publishAged('http', [{ version: '1.0.0', ...httpFields }, { version: '1.1.0', ...httpFields }]);
    publishAged('zip', [
      { version: '1.0.0', dependencies: { http: '~1.0.0' }, platform: [buildSpecAcceptedCheck([{ http: '1.0.0' }])] },
      { version: '1.1.0', hoursAgo: YOUNG_HOURS_AGO, dependencies: { http: '^1.0.0' } },
    ]);
    specWorld.manifest = buildSpecManifest(
      { http: '^1.0.0' },
      { unsafeDependencies: { json: '^1.0.0', zip: '^1.0.0' } },
    );

    const installed = getSpecValue(
      await installCommand.run(
        { options: { 'frozen-lockfile': null }, positionals: [] },
        buildSpecCommandContext(),
      ),
    );

    expect(installed.releaseAgeExclusion?.versions.map(({ name }) => name)).toEqual(['http', 'json', 'zip']);
    expect(installed.releaseAgeExclusion?.addCommands).toEqual([]);
    getSpecValue(await runAdd(['http']));
    getSpecValue(await runAdd(['json', 'zip'], { isUnsafe: true }));
    expect(listLockedVersions()).toEqual({ http: '1.0.0', json: '1.1.0', zip: '1.1.0' });
  });

  it('suggests a call with a new range for a young version the range it settled keeps out', async () =>
  {
    publishAged('json', [{ version: '0.1.0' }, { version: '0.2.0', hoursAgo: YOUNG_HOURS_AGO }]);

    const added = getSpecValue(await runAdd(['json'], { allowsYoung: false }));
    const commands = added.install.releaseAgeExclusion?.addCommands ?? [];

    expect(listLockedVersions()).toEqual({ json: '0.1.0' });
    expect(commands).toEqual(['bell add --allow-young --registry https://r.test json@^0.2.0']);
    getSpecValue(await runSuggestedAdd(commands.join()));
    expect(listLockedVersions()).toEqual({ json: '0.2.0' });
    expect(specWorld.manifest.dependencies).toEqual({ json: '^0.2.0' });
  });

  it('suggests no call for a version that only a young package beside it keeps out', async () =>
  {
    publishAged('json', [{ version: '1.0.0' }, { version: '1.0.5' }, { version: '1.1.0' }]);
    publishAged('http', [
      { version: '1.0.0', dependencies: { json: '~1.0.0' }, platform: [buildSpecAcceptedCheck([{}])] },
      { version: '1.1.0', hoursAgo: YOUNG_HOURS_AGO, dependencies: { json: '^1.0.0' } },
    ]);
    specWorld.manifest = buildSpecManifest({ http: '^1.0.0', json: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({
      http: buildLockedRegistryPackage('http', '1.0.0', ['json']),
      json: buildLockedRegistryPackage('json', '1.0.0'),
    });

    const updated = getSpecValue(
      await updateCommand.run({ options: {}, positionals: ['json'] }, buildSpecCommandContext()),
    );

    expect(updated.releaseAgeExclusion).toEqual({
      versions: [{ name: 'json', version: '1.1.0', outgrownList: null }],
      entries: ['http'],
      addCommands: [],
      commandsAfterEntries: ['bell update --registry https://r.test json'],
    });
  });
});

describe('addCommand with --allow-failed-proof and a young version', () =>
{
  beforeEach(() =>
  {
    resetSpecWorld();
    publishAged('acme__file_path', [{ version: '1.4.0', hoursAgo: YOUNG_HOURS_AGO, platform: 'refused' }]);
    specWorld.manifest = buildSpecPinnedManifest({});
  });

  it('takes it with --allow-young, and writes both entries', async () =>
  {
    const { added } = await runFailedProofAdd({ allowsYoung: true });

    expect(getSpecValue(added).addedReleaseAgeExclusions).toEqual(['acme__file_path']);
    expect(specWorld.manifest).toMatchObject({
      failedProofDependencies: { acme__file_path: '1.4.0' },
      minimumReleaseAgeExclude: ['acme__file_path'],
    });
    expect(listLockedVersions()).toEqual({ acme__file_path: '1.4.0' });
  });

  it('fails for its age without --allow-young, and names the call with both options', async () =>
  {
    const { added } = await runFailedProofAdd();

    expect(getSpecError(added)).toMatchObject({
      code: 'release-age-unmet',
      fix:
        `Run the command again after ${YOUNG_END_TEXT}. Or do not wait: run \`bell add --allow-young --registry https://r.test @acme/file_path@1.4.0 --allow-failed-proof\`. It adds "acme__file_path" to minimumReleaseAgeExclude in rattlebell.json.`,
    });
    expect([specWorld.savedManifests, specWorld.savedLockfiles]).toEqual([[], []]);
  });

  it.each<{ title: string; run: Parameters<typeof runFailedProofAdd>[0]; }>([
    { title: 'nobody can answer', run: { isUnattended: true } },
    {
      title: 'the check shows no failure',
      run: { detail: buildFinishedDetail({ state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 60 } }) },
    },
    {
      title: 'the cause is unknown',
      run: { detail: buildFinishedDetail({ state: 'refused', cause: { kind: 'moon-phase' } }) },
    },
    {
      title: 'the pin changes',
      run: {
        editProject: () =>
        {
          specWorld.manifest = buildSpecManifest({});
        },
      },
    },
  ])('keeps --allow-young in the call of the fix where $title', async ({ run }) =>
  {
    const { added } = await runFailedProofAdd({ ...run, allowsYoung: true });

    expect(getSpecError(added).fix).toContain(
      `\`bell add --allow-young --registry https://r.test ${FILE_PATH_VERSION} --allow-failed-proof\``,
    );
  });

  it.each<{ platform: SpecPlatform; command: string; }>([
    { platform: 'accepted', command: '`bell add --allow-young --registry https://r.test @acme/file_path@1.4.0`' },
    {
      platform: 'pending',
      command: '`bell add --allow-young --registry https://r.test @acme/file_path@1.4.0 --unsafe`',
    },
  ])('keeps --allow-young in the call for a version that is $platform', async ({ platform, command }) =>
  {
    specWorld.documents = [];
    publishAged('acme__file_path', [{ version: '1.4.0', hoursAgo: YOUNG_HOURS_AGO, platform: platform }]);

    const { added } = await runFailedProofAdd({ allowsYoung: true });

    expect(getSpecError(added).fix).toContain(command);
  });
});
