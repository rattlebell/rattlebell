import { beforeEach, describe, expect, it } from 'vitest';

import type { FakeRegistryAnswer } from '@rattlebell/contract/client.fixtures';

import type { SpecPackageDocumentDetails } from '../testing/dependency-commands.ts';
import type { UpdateResult } from './update.ts';

import { buildJsonAnswer, fakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import {
  buildSpecClause,
  buildSpecContracts,
  buildSpecFunction,
} from '@rattlebell/contract/contracts-document.fixtures';
import { buildSpecAcceptedCheck, buildSpecVersionAdvisory } from '@rattlebell/contract/package-document.fixtures';

import '../testing/dependency-command-mocks.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { specUnreadError } from '../testing/capability-readings.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import { buildSpecContractsRoute, serveSpecContracts } from '../testing/contracts.ts';
import {
  buildLockedRegistryPackage,
  buildSpecCommandContext,
  buildSpecContractsFetch,
  buildSpecLockfile,
  buildSpecManifest,
  buildSpecOfflineCommandContext,
  publishSpecAgedPackage,
  publishSpecPackage,
  resetSpecWorld,
  specWorld,
  toSpecName,
} from '../testing/dependency-commands.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { runSpecUpdate } from '../testing/project-updates.ts';
import { updateCommand } from './update.ts';

// kept: the function promises its result. weak: it promises nothing. null: the registry holds no contracts.
type SpecPromise = 'kept' | 'weak' | null;

const serveContracts = (name: string, version: string, promise: SpecPromise): void =>
{
  const identity = { name: name, version: version };
  const clauses = promise === 'kept' ? [buildSpecClause('ensures', 'result >= 0')] : [];

  serveSpecContracts(
    identity,
    promise === null
      ? null
      : buildSpecContracts({ ...identity, functions: [buildSpecFunction(`${name}::parse`, { clauses: clauses })] }),
  );
};

const publishPromises = (
  name: string,
  promises: Record<string, SpecPromise>,
  details: SpecPackageDocumentDetails = {},
): void =>
{
  publishSpecPackage(name, Object.keys(promises), details);

  for (const [version, promise] of Object.entries(promises))
  {
    serveContracts(name, version, promise);
  }
};

const lockJson = (range: string, version = '1.0.0'): void =>
{
  specWorld.manifest = buildSpecManifest({ json: range });
  specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', version) });
};

const lockHttpWithJson = (): void =>
{
  specWorld.manifest = buildSpecManifest({ http: '^1.0.0' });
  specWorld.lockfile = buildSpecLockfile({
    http: buildLockedRegistryPackage('http', '1.0.0', ['json']),
    json: buildLockedRegistryPackage('json', '1.0.0'),
  });
};

// In the project of the spec, whose registry also serves contracts, unless a case gives another context.
const runUpdate = (
  params: Partial<Parameters<typeof runSpecUpdate>[0]> = {},
): ReturnType<typeof runSpecUpdate> =>
{
  return runSpecUpdate({
    context: buildSpecCommandContext({}, buildSpecContractsFetch(fakeRegistry.fetch)),
    ...params,
  });
};

// The files of the project as they stand now.
const getSpecProject = (): Pick<typeof specWorld, 'manifest' | 'lockfile'> =>
{
  return { manifest: specWorld.manifest, lockfile: specWorld.lockfile };
};

// Runs the command the report states for the package, on the project the report says it counts from.
const runStatedCommand = async (params: {
  updated: UpdateResult;
  name: string;
  previousProject: ReturnType<typeof getSpecProject>;
}): Promise<UpdateResult> =>
{
  const heldBack = params.updated.heldBack?.find(({ name }) => name === params.name);

  if (heldBack === undefined)
  {
    throw new Error(`The update held no ${params.name} back.`);
  }

  if (heldBack.updateCommandProject === 'previous')
  {
    Object.assign(specWorld, params.previousProject);
  }

  const words = heldBack.updateCommand.replace('bell update', '').replace('--registry https://r.test', '')
    .split(' ')
    .filter((word) => word !== '');

  return getSpecValue(
    await runUpdate({ latest: words.includes('--latest'), names: words.filter((word) => word !== '--latest') }),
  );
};

// Each version the registry was asked for, in order.
const listAskedVersions = (): string[] =>
{
  return fakeRegistry.requests.map(({ path }) =>
  {
    const [name, version] = path.replace('/api/v1/packages/', '').replace('/contracts', '').split('/versions/');

    return `${name}@${version}`;
  });
};

beforeEach(() =>
{
  resetSpecWorld();
  fakeRegistry.reset();
});

describe('bell update with the contracts of what it moves', () =>
{
  it.each([true, false])('compares each package that moves, direct or not, with dry run %s', async (dryRun) =>
  {
    publishPromises('http', { '1.0.0': 'kept', '1.1.0': 'weak' }, {
      dependencies: { '1.0.0': { json: '^1.0.0', yaml: '^1.0.0' }, '1.1.0': { json: '^1.0.0', toml: '^1.0.0' } },
    });
    publishPromises('json', { '1.0.0': 'kept', '1.1.0': 'weak' });
    publishPromises('toml', { '1.0.0': 'kept' });
    publishPromises('yaml', { '1.0.0': 'kept' });
    specWorld.manifest = buildSpecManifest({ http: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({
      http: buildLockedRegistryPackage('http', '1.0.0', ['json', 'yaml']),
      json: buildLockedRegistryPackage('json', '1.0.0'),
      yaml: buildLockedRegistryPackage('yaml', '1.0.0'),
    });

    const updated = getSpecValue(await runUpdate({ dryRun: dryRun }));

    expect(updated.contracts.packages).toMatchObject([
      {
        name: 'http',
        previousVersion: '1.0.0',
        version: '1.1.0',
        diffCommand: 'bell diff --registry https://r.test http@1.0.0 http@1.1.0',
        comparison: { kind: 'compared', changes: [{ tier: 'weaker', path: 'http::parse' }] },
      },
      {
        name: 'json',
        previousVersion: '1.0.0',
        version: '1.1.0',
        comparison: { kind: 'compared', changes: [{ tier: 'weaker', path: 'json::parse' }] },
      },
    ]);
    expect(updated.heldBack).toBeNull();
    expect(listAskedVersions()).toEqual(['http@1.0.0', 'http@1.1.0', 'json@1.0.0', 'json@1.1.0']);
  });

  it.each<{ cause: string; answer: FakeRegistryAnswer; reason: string; }>([
    {
      cause: 'pending',
      answer: buildJsonAnswer(200, { state: 'pending' }),
      reason: 'The registry has not made the contracts of json 1.1.0 yet.',
    },
    {
      cause: 'none',
      answer: buildJsonAnswer(200, { state: 'none' }),
      reason: 'The registry holds no contracts of json 1.1.0.',
    },
    {
      cause: 'not-found',
      answer: buildJsonAnswer(404, { code: 'not-found', message: 'No such version.', fix: 'Take another one.' }),
      reason: 'The registry knows no contracts of json 1.1.0.',
    },
  ])('updates and names the call that builds the contracts for the cause $cause', async ({ cause, answer, reason }) =>
  {
    publishPromises('json', { '1.0.0': 'kept', '1.1.0': 'kept' });
    fakeRegistry.answerRoute(buildSpecContractsRoute({ name: 'json', version: '1.1.0' }), [answer]);
    lockJson('^1.0.0');

    const updated = getSpecValue(await runUpdate());

    expect(updated.changes).toMatchObject([{ tookVersion: '1.1.0' }]);
    expect(updated.contracts.packages).toMatchObject([{
      comparison: {
        kind: 'not-compared',
        cause: cause,
        versionWithoutContracts: '1.1.0',
        reason: reason,
        fix:
          'Run `bell diff --registry https://r.test json@1.0.0 json@1.1.0`, which builds the contracts the registry lacks.',
      },
    }]);
  });

  it('updates and says how to compare later where the registry fails', async () =>
  {
    publishPromises('json', { '1.0.0': 'kept', '1.1.0': 'kept' });
    fakeRegistry.answerRoute(buildSpecContractsRoute({ name: 'json', version: '1.1.0' }), [UNREACHABLE_ANSWER]);
    lockJson('^1.0.0');

    const updated = getSpecValue(await runUpdate());

    expect(updated.lockfileChanged).toBe(true);
    expect(updated.contracts.packages).toMatchObject([{
      comparison: {
        kind: 'not-compared',
        cause: 'request-failed',
        versionWithoutContracts: '1.1.0',
        reason: 'The registry did not answer at https://r.test/api/v1/packages/json/versions/1.1.0/contracts.',
        fix:
          'Check the network connection and the registry URL, then run the command again. Once the registry answers, compare the two versions of each package with `bell diff --registry https://r.test <name>@<version> <name>@<version>`.',
      },
    }]);
  });

  it('names the locked version where both lack their contracts', async () =>
  {
    publishPromises('json', { '1.0.0': null, '1.1.0': null });
    lockJson('^1.0.0');

    expect(getSpecValue(await runUpdate()).contracts.packages).toMatchObject([{
      comparison: { kind: 'not-compared', cause: 'none', versionWithoutContracts: '1.0.0' },
    }]);
  });

  it('asks nobody offline, and says the same of every package', async () =>
  {
    publishPromises('json', { '1.0.0': 'kept', '1.1.0': 'kept' });
    publishPromises('yaml', { '1.0.0': 'kept', '1.1.0': 'kept' });
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0', yaml: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({
      json: buildLockedRegistryPackage('json', '1.0.0'),
      yaml: buildLockedRegistryPackage('yaml', '1.0.0'),
    });

    const context = buildSpecOfflineCommandContext();
    const { packages } = getSpecValue(await runUpdate({ dryRun: true, context: context })).contracts;

    const comparison = {
      cause: 'offline',
      reason: 'This run is offline, so nobody asked the registry for the contracts.',
      fix:
        'Once the network is there, compare the two versions of each package with `bell diff --registry https://r.test <name>@<version> <name>@<version>`.',
    };

    expect(packages).toMatchObject([
      { name: 'json', comparison: comparison },
      { name: 'yaml', comparison: comparison },
    ]);
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('asks for each version once, also where an edit of the project repeats the plan', async () =>
  {
    publishPromises('json', { '1.0.0': 'kept', '1.1.0': 'weak' });
    lockJson('^1.0.0');
    specWorld.editDuringReview = () =>
    {
      specWorld.manifest = { ...specWorld.manifest, description: 'Edited while the review ran.' };
    };

    getSpecValue(await runUpdate({ weakerContracts: false }));
    getSpecValue(await runUpdate());

    expect(specWorld.reviews.length).toBeGreaterThan(2);
    // Two runs, each with a reader of its own.
    expect(listAskedVersions()).toEqual(['json@1.0.0', 'json@1.1.0', 'json@1.0.0', 'json@1.1.0']);
  });

  it('says in one line before the lockfile is written what weakens, and lists it before the capabilities', async () =>
  {
    publishPromises('json', { '1.0.0': 'kept', '1.1.0': 'weak' });
    lockJson('^1.0.0');
    specWorld.capabilityReview = { gained: [], unread: [{ name: toSpecName('json'), error: specUnreadError }] };

    const updated = getSpecValue(await runUpdate());

    expect(specWorld.events.filter((event) => event.kind === 'notice')).toEqual([
      { kind: 'notice', text: 'Weakens a contract, or may: json 1.0.0 → 1.1.0 (promises less, or asks for more)' },
    ]);
    expect(drawSpecResult(updateCommand, updated).plain).toBe(`Packages  1 changed
Lockfile  written
json  1.0.0 → 1.1.0
warning  Promises less, or asks for more: 1 change in 1 package
  json 1.0.0 → 1.1.0: json::parse: clause ensures gone
    was: result >= 0
This compares texts and proves nothing: whether a new clause implies the old one stays unknown
Not compared: constants, statics, type aliases, traits, macros, what another crate declares, and the definitions a clause names
warning  Could not read what 1 package may do
  json: The compiler ended early.
  Fix: Run \`bell capabilities\` again.
`);
  });

  it('shows in a dry run what the option would hold back', async () =>
  {
    publishPromises('json', { '1.0.0': 'kept', '1.1.0': 'weak' });
    lockJson('^1.0.0');

    const planned = getSpecValue(await runUpdate({ weakerContracts: false, dryRun: true }));

    expect(specWorld.events.filter((event) => event.kind === 'notice')).toEqual([]);
    expect(drawSpecResult(updateCommand, planned).person).toBe(`
  Dry run. Project files unchanged. Skipped package downloads and the capability review.

  ✓ Packages   none would move
  ✓ Lockfile   unchanged

  ▲ Held back for their contracts: 1 package
    json would stay at 1.0.0, held back from 1.1.0
      Promises less, or asks for more: json 1.0.0 → 1.1.0: json::parse: clause ensures gone
      was: result >= 0
      b diff --registry https://r.test json@1.0.0 json@1.1.0 shows every change
      After the update, b update --registry https://r.test json takes 1.1.0 anyway

  This compares texts and proves nothing: whether a new clause implies the old one stays unknown
  Not compared: constants, statics, type aliases, traits, macros, what another crate declares, and
  the definitions a clause names
`);
  });

  it('reports one activity with a count for all versions', async () =>
  {
    publishPromises('json', { '1.0.0': 'kept', '1.1.0': 'kept' });
    lockJson('^1.0.0');
    getSpecValue(await runUpdate());

    const activities = specWorld.events.filter((event) => event.kind === 'activity');

    expect(activities.filter(({ label }) => label === 'Asking the registry for contracts')).toMatchObject([
      { progress: { done: 0, total: 2 } },
      { progress: { done: 1, total: 2 } },
      { progress: { done: 2, total: 2 } },
    ]);
  });
});

describe('bell update --no-weaker-contracts', () =>
{
  it('passes a check where the only update would weaken a contract', async () =>
  {
    publishPromises('json', { '1.0.0': 'kept', '1.1.0': 'weak' });
    lockJson('^1.0.0');
    const context = buildSpecCommandContext({}, buildSpecContractsFetch(fakeRegistry.fetch));
    const run = await runSpecBellInContext(context, ['update', '--check', '--no-weaker-contracts', '--json']);

    expect(run.exitStatus).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({
      result: { changes: [], wouldChangeLockfile: false, heldBack: [{ heldBackVersion: '1.1.0' }] },
    });
    expect(specWorld.writes).toEqual([]);
  });

  it.each([true, false])('takes the newest version that weakens nothing, with dry run %s', async (dryRun) =>
  {
    publishPromises(
      'json',
      { '1.0.0': 'kept', '1.1.0': 'weak', '1.2.0': 'kept', '1.3.0': 'weak', '1.4.0': 'kept', '1.5.0': 'weak' },
      { yanks: { '1.4.0': { message: 'Broken.', yankedAt: '2025-12-01T00:00:00.000Z' } } },
    );
    lockJson('^1.0.0');

    const updated = getSpecValue(await runUpdate({ weakerContracts: false, dryRun: dryRun }));

    expect(updated.changes).toEqual([{ kind: 'moved', name: 'json', leftVersion: '1.0.0', tookVersion: '1.2.0' }]);
    expect(updated.contracts.packages).toMatchObject([
      { version: '1.2.0', comparison: { kind: 'compared', changes: [] } },
    ]);
    expect(updated.heldBack).toMatchObject([{
      name: 'json',
      lockedVersion: '1.0.0',
      tookVersion: '1.2.0',
      heldBackVersion: '1.5.0',
      causes: [
        { name: 'json', version: '1.5.0', diffCommand: 'bell diff --registry https://r.test json@1.0.0 json@1.5.0' },
        { name: 'json', version: '1.3.0' },
      ],
      fixedAdvisories: [],
      updateCommand: 'bell update --registry https://r.test json',
    }]);
    // The yanked version is no candidate.
    expect(listAskedVersions()).toEqual(['json@1.0.0', 'json@1.5.0', 'json@1.1.0', 'json@1.2.0', 'json@1.3.0']);
  });

  it('answers an empty list where nothing is held back', async () =>
  {
    publishPromises('json', { '1.0.0': 'kept', '1.1.0': 'kept' });
    lockJson('^1.0.0');

    expect(getSpecValue(await runUpdate({ weakerContracts: false }))).toMatchObject({
      changes: [{ tookVersion: '1.1.0' }],
      heldBack: [],
    });
  });

  it('settles a package whose locked version has no contracts in one step, with one cause', async () =>
  {
    publishPromises('json', { '1.0.0': null, '1.1.0': 'kept', '1.2.0': 'kept', '1.3.0': 'kept' });
    lockJson('^1.0.0');

    const updated = getSpecValue(await runUpdate({ weakerContracts: false }));

    expect(updated.changes).toEqual([]);
    expect(updated.heldBack).toMatchObject([{
      tookVersion: '1.0.0',
      heldBackVersion: '1.3.0',
      causes: [{
        version: '1.3.0',
        comparison: { kind: 'not-compared', cause: 'none', versionWithoutContracts: '1.0.0' },
      }],
    }]);
    expect(updated.heldBack?.[0]?.causes).toHaveLength(1);
    expect(listAskedVersions()).toEqual(['json@1.0.0', 'json@1.3.0']);
  });

  it('holds every package back offline', async () =>
  {
    publishPromises('json', { '1.0.0': 'kept', '1.1.0': 'kept' });
    lockJson('^1.0.0');

    const updated = getSpecValue(
      await runUpdate({ weakerContracts: false, dryRun: true, context: buildSpecOfflineCommandContext() }),
    );

    expect(updated).toMatchObject({ changes: [], heldBack: [{ causes: [{ comparison: { cause: 'offline' } }] }] });
  });

  it('holds a parent back for its child, and names both in the command that takes them', async () =>
  {
    publishPromises('http', { '1.0.0': 'kept', '1.1.0': 'kept' }, {
      dependencies: { '1.0.0': { json: '^1.0.0' }, '1.1.0': { json: '^1.1.0' } },
    });
    publishPromises('json', { '1.0.0': 'kept', '1.1.0': 'weak' });
    lockHttpWithJson();

    const updated = getSpecValue(await runUpdate({ weakerContracts: false }));

    expect(updated.changes).toEqual([]);
    expect(updated.heldBack).toMatchObject([
      {
        name: 'http',
        heldBackVersion: '1.1.0',
        causes: [{ name: 'json', version: '1.1.0' }],
        updateCommand: 'bell update --registry https://r.test http json',
      },
      {
        name: 'json',
        heldBackVersion: '1.1.0',
        causes: [{ name: 'json', version: '1.1.0' }],
        updateCommand: 'bell update --registry https://r.test json',
      },
    ]);
  });

  it('asks for no version the ranges exclude, and names none as left out', async () =>
  {
    publishPromises('json', { '1.0.0': 'kept', '1.1.0-rc.1': 'weak', '1.1.0': 'weak' });
    lockJson('^1.0.0');

    const updated = getSpecValue(await runUpdate({ weakerContracts: false }));

    expect(updated.heldBack).toMatchObject([{ heldBackVersion: '1.1.0', causes: [{ version: '1.1.0' }] }]);
    expect(updated.heldBack?.[0]?.causes).toHaveLength(1);
    expect(listAskedVersions()).toEqual(['json@1.0.0', 'json@1.1.0']);
  });

  it('names the package the platform accepted the version with, and not another one left out', async () =>
  {
    publishPromises('codec', { '1.0.0': 'kept', '1.1.0': 'weak' });
    publishPromises('http', { '1.0.0': 'kept', '1.1.0': 'kept' }, {
      dependencies: { '1.0.0': { json: '^1.0.0' }, '1.1.0': { json: '^1.0.0' } },
      platforms: { '1.1.0': [buildSpecAcceptedCheck([{ json: '1.1.0' }])] },
    });
    publishPromises('json', { '1.0.0': 'kept', '1.1.0': 'weak' });
    specWorld.manifest = buildSpecManifest({ codec: '^1.0.0', http: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({
      codec: buildLockedRegistryPackage('codec', '1.0.0'),
      http: buildLockedRegistryPackage('http', '1.0.0', ['json']),
      json: buildLockedRegistryPackage('json', '1.0.0'),
    });

    const heldBack = getSpecValue(await runUpdate({ weakerContracts: false })).heldBack ?? [];
    const http = heldBack.find(({ name }) => name === 'http');

    expect(http).toMatchObject({
      heldBackVersion: '1.1.0',
      causes: [{ name: 'json', version: '1.1.0' }],
      isCauseKnown: true,
      updateCommand: 'bell update --registry https://r.test http json',
    });
    expect(http?.causes).toHaveLength(1);
  });

  it('names every package in a --latest command whose combinations keep one another back', async () =>
  {
    publishPromises('http', { '1.0.0': 'kept', '2.0.0': 'kept' }, {
      dependencies: { '1.0.0': { json: '>=1.0.0' }, '2.0.0': { json: '>=1.0.0' } },
      platforms: {
        '1.0.0': [buildSpecAcceptedCheck([{ json: '1.0.0' }])],
        '2.0.0': [buildSpecAcceptedCheck([{ json: '2.0.0' }])],
      },
    });
    publishPromises('json', { '1.0.0': 'kept', '2.0.0': 'weak' });
    lockHttpWithJson();
    specWorld.manifest = buildSpecManifest({ http: '^1.0.0', json: '^1.0.0' });

    const updated = getSpecValue(await runUpdate({ weakerContracts: false, latest: true }));

    expect(updated.changes).toEqual([]);
    expect(updated.heldBack).toMatchObject([
      { name: 'http', updateCommand: 'bell update --latest --registry https://r.test http json' },
      { name: 'json', updateCommand: 'bell update --latest --registry https://r.test json http' },
    ]);
    // The call the report names takes both.
    expect(getSpecValue(await runUpdate({ latest: true, names: ['http', 'json'] })).changes).toMatchObject([
      { name: 'http', tookVersion: '2.0.0' },
      { name: 'json', tookVersion: '2.0.0' },
    ]);
  });

  it('judges in a further round what only another graph moves', async () =>
  {
    publishPromises('http', { '1.0.0': 'kept', '1.1.0': 'kept', '1.2.0': 'weak' }, {
      dependencies: { '1.0.0': { json: '^1.0.0' }, '1.1.0': { json: '^1.1.0' }, '1.2.0': { json: '1.0.0' } },
    });
    publishPromises('json', { '1.0.0': 'kept', '1.1.0': 'weak' });
    lockHttpWithJson();

    const updated = getSpecValue(await runUpdate({ weakerContracts: false }));

    expect(updated.changes).toEqual([]);
    expect(updated.heldBack).toMatchObject([{
      name: 'http',
      tookVersion: '1.0.0',
      heldBackVersion: '1.2.0',
      causes: [{ name: 'http', version: '1.2.0' }],
    }]);
    expect(listAskedVersions().toSorted()).toEqual([
      'http@1.0.0',
      'http@1.1.0',
      'http@1.2.0',
      'json@1.0.0',
      'json@1.1.0',
    ]);
  });

  it('names the advisory the version held back fixes', async () =>
  {
    const advisory = buildSpecVersionAdvisory();

    publishPromises('json', { '1.0.0': 'kept', '1.1.0': 'weak' }, {
      advisories: { '1.0.0': [advisory], '1.1.0': [] },
    });
    lockJson('^1.0.0');

    expect(getSpecValue(await runUpdate({ weakerContracts: false })).heldBack).toMatchObject([
      {
        tookVersion: '1.0.0',
        heldBackVersion: '1.1.0',
        fixedAdvisories: [{ name: 'json', version: '1.0.0', advisory: advisory }],
      },
    ]);
  });

  it('lets no farther young version in for the fix of an advisory it holds back, and says that it waits', async () =>
  {
    publishSpecAgedPackage('json', [
      { version: '1.0.0', advisories: [buildSpecVersionAdvisory()] },
      { version: '1.0.1', hoursAgo: 5 },
      { version: '1.0.2', hoursAgo: 1 },
    ]);
    serveContracts('json', '1.0.0', 'kept');
    serveContracts('json', '1.0.1', 'weak');
    serveContracts('json', '1.0.2', 'kept');
    lockJson('^1.0.0');

    expect(getSpecValue(await runUpdate({ weakerContracts: false }))).toMatchObject({
      changes: [],
      heldBack: [{ tookVersion: '1.0.0', heldBackVersion: '1.0.1' }],
      youngFixes: [],
      waitingFixes: [{ name: 'json', version: '1.0.2', youngVersions: [{ name: 'json', version: '1.0.2' }] }],
    });
    expect(getSpecValue(await runUpdate())).toMatchObject({
      changes: [{ tookVersion: '1.0.1' }],
      youngFixes: [{ name: 'json', version: '1.0.1' }],
    });
  });

  it('names a package it keeps at a yanked version, since the older one weakens a contract', async () =>
  {
    publishPromises('json', { '1.1.0': 'weak', '1.2.0': 'kept' }, {
      yanks: { '1.2.0': { message: 'Broken.', yankedAt: '2025-12-01T00:00:00.000Z' } },
    });
    lockJson('^1.0.0', '1.2.0');

    expect(getSpecValue(await runUpdate()).changes).toMatchObject([{ tookVersion: '1.1.0' }]);
    lockJson('^1.0.0', '1.2.0');

    expect(getSpecValue(await runUpdate({ weakerContracts: false }))).toMatchObject({
      changes: [],
      heldBack: [{ tookVersion: '1.2.0', heldBackVersion: '1.1.0', causes: [{ version: '1.1.0' }] }],
      yanks: { yanked: [{ name: 'json', version: '1.2.0' }] },
    });
  });

  it('keeps --latest in the command, and the range at what it took', async () =>
  {
    publishPromises('json', { '1.0.0': 'kept', '2.0.0': 'kept', '3.0.0': 'weak' });
    lockJson('^1.0.0');

    const updated = getSpecValue(await runUpdate({ weakerContracts: false, latest: true }));

    expect(updated.rangeChanges).toEqual([{ name: 'json', from: '^1.0.0', to: '^2.0.0' }]);
    expect(updated.heldBack).toMatchObject([
      { heldBackVersion: '3.0.0', updateCommand: 'bell update --latest --registry https://r.test json' },
    ]);
  });

  it('states the call on the project from before, where the ranges the update wrote keep the version out', async () =>
  {
    publishPromises('http', { '1.0.0': 'kept', '2.0.0': 'weak' }, {
      dependencies: { '2.0.0': { json: '^1.0.0' } },
    });
    publishPromises('json', { '1.0.0': 'kept', '2.0.0': 'kept' });
    specWorld.manifest = buildSpecManifest({ http: '^1.0.0', json: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({
      http: buildLockedRegistryPackage('http', '1.0.0'),
      json: buildLockedRegistryPackage('json', '1.0.0'),
    });

    const previousProject = getSpecProject();
    const updated = getSpecValue(await runUpdate({ weakerContracts: false, latest: true }));

    expect(updated.rangeChanges).toEqual([{ name: 'json', from: '^1.0.0', to: '^2.0.0' }]);
    expect(updated.heldBack).toMatchObject([{ name: 'http', tookVersion: '1.0.0', heldBackVersion: '2.0.0' }]);

    const taken = await runStatedCommand({ updated: updated, name: 'http', previousProject: previousProject });

    expect(taken.changes).toEqual([{ kind: 'moved', name: 'http', leftVersion: '1.0.0', tookVersion: '2.0.0' }]);
    expect(updated.heldBack).toMatchObject([
      { updateCommand: 'bell update --latest --registry https://r.test', updateCommandProject: 'previous' },
    ]);
  });

  it('names the dependent too, where the package alone would go past the version held back', async () =>
  {
    publishPromises('http', { '1.0.0': 'kept', '1.1.0': 'kept' }, {
      dependencies: { '1.1.0': { json: '^1.0.0' } },
      platforms: { '1.1.0': [buildSpecAcceptedCheck([{ json: '1.0.0' }, { json: '1.1.0' }])] },
    });
    publishPromises('json', { '1.0.0': 'kept', '1.1.0': 'weak', '1.2.0': 'weak' });
    specWorld.manifest = buildSpecManifest({ http: '^1.0.0', json: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({
      http: buildLockedRegistryPackage('http', '1.1.0', ['json']),
      json: buildLockedRegistryPackage('json', '1.0.0'),
    });

    const previousProject = getSpecProject();
    const updated = getSpecValue(await runUpdate({ weakerContracts: false }));

    expect(updated.heldBack).toMatchObject([{ name: 'json', tookVersion: '1.0.0', heldBackVersion: '1.1.0' }]);

    const taken = await runStatedCommand({ updated: updated, name: 'json', previousProject: previousProject });

    // http stays at its version, so json alone moves.
    expect(taken.changes).toEqual([{ kind: 'moved', name: 'json', leftVersion: '1.0.0', tookVersion: '1.1.0' }]);
    expect(updated.heldBack).toMatchObject([
      { updateCommand: 'bell update --registry https://r.test json http', updateCommandProject: 'updated' },
    ]);
  });

  it('keeps the suggested retry read-only when the contract rule leaves no graph to check', async () =>
  {
    publishPromises('json', { '1.0.0': 'kept', '1.1.0': 'weak' });
    lockJson('^1.1.0');

    const error = getSpecError(await runUpdate({ weakerContracts: false, check: true, names: ['json'] }));

    expect(error.code).toBe('resolution-conflict');
    expect(error.fix).toContain('`bell update --check --registry https://r.test json`');
    expect(specWorld.writes).toEqual([]);
  });

  it('fails where no graph is left, names what it held back and the call without the option, and writes nothing', async () =>
  {
    publishPromises('json', { '1.0.0': 'kept', '1.1.0': 'weak', '1.2.0': 'weak' });
    lockJson('^1.1.0');

    expect(getSpecError(await runUpdate({ weakerContracts: false, names: ['json'] }))).toEqual({
      code: 'resolution-conflict',
      message:
        'With --no-weaker-contracts, no set of versions fits together. The option held back for their contracts: json 1.2.0, json 1.1.0.',
      fix:
        'Run `bell update --registry https://r.test json` without the option, which takes the newest versions and warns of each weaker contract.',
    });
    expect(specWorld.writes).toEqual([]);
  });
});
