import { beforeEach, describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import type { SpecAgedVersion } from '../testing/package-documents.ts';
import type { InstallCommandResult } from './install.ts';

import { buildSpecVersionAdvisory } from '@rattlebell/contract/package-document.fixtures';

import '../testing/dependency-command-mocks.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  buildLockedRegistryPackage,
  buildSpecCommandContext,
  buildSpecLockfile,
  buildSpecManifest,
  publishSpecAgedPackage,
  resetSpecWorld,
  specWorld,
} from '../testing/dependency-commands.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { runSpecAdd } from '../testing/project-adds.ts';
import { runSpecUpdate } from '../testing/project-updates.ts';
import { getSpecLockedVersions } from '../testing/resolver-world.ts';
import { installCommand } from './install.ts';
import { updateCommand } from './update.ts';

const advisory = buildSpecVersionAdvisory();
const affectedJson: SpecAgedVersion = { version: '1.0.0', advisories: [advisory] };
const youngJson: SpecAgedVersion = { version: '1.0.1', hoursAgo: 3 };

const youngJsonFix = {
  name: 'json',
  version: '1.0.1',
  publishedAt: '2025-12-31T21:00:00.000Z',
  ageMs: 10_800_000,
  closedAdvisories: [advisory],
};

// The real resolver runs here, which install.spec.ts replaces.
const runInstall = (frozenLockfile: boolean | null): Promise<BellResult<InstallCommandResult>> =>
{
  return installCommand.run(
    { options: { 'frozen-lockfile': frozenLockfile }, positionals: [] },
    buildSpecCommandContext(),
  );
};

const lockJson = (version: string): void =>
{
  specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
  specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', version) });
};

const listLockedVersions = (): Record<string, string> =>
{
  return specWorld.lockfile === null ? {} : getSpecLockedVersions(specWorld.lockfile);
};

// The fix needs a young version of text, which closes no advisory.
const publishWaitingFix = (): void =>
{
  publishSpecAgedPackage('json', [affectedJson, { ...youngJson, dependencies: { text: '^1.1.0' } }]);
  publishSpecAgedPackage('text', [{ version: '1.0.0' }, { version: '1.1.0', hoursAgo: 10 }]);
};

beforeEach(() =>
{
  resetSpecWorld();
});

describe('a young version that closes an advisory', () =>
{
  it.each([false, true])('is what bell add takes with no entry for its age, --allow-young %s', async (allowsYoung) =>
  {
    publishSpecAgedPackage('json', [affectedJson, youngJson]);

    const added = getSpecValue(
      await runSpecAdd({ context: buildSpecCommandContext(), positionals: ['json'], allowsYoung: allowsYoung }),
    );

    expect(added).toMatchObject({
      added: [{ name: 'json', range: '^1.0.1' }],
      addedReleaseAgeExclusions: [],
      install: { youngFixes: [youngJsonFix], waitingFixes: [], releaseAgeExclusion: null },
    });
    expect(specWorld.savedManifests).toEqual([buildSpecManifest({ json: '^1.0.1' })]);
  });

  it('is what a first install takes, also below a direct dependency', async () =>
  {
    publishSpecAgedPackage('http', [{ version: '1.0.0', dependencies: { json: '^1.0.0' } }]);
    publishSpecAgedPackage('json', [affectedJson, youngJson]);
    specWorld.manifest = buildSpecManifest({ http: '^1.0.0' });

    expect(getSpecValue(await runInstall(null)).youngFixes).toEqual([youngJsonFix]);
    expect(listLockedVersions()).toEqual({ http: '1.0.0', json: '1.0.1' });
  });

  it('is what bell update moves to, and stands in both forms of its result', async () =>
  {
    publishSpecAgedPackage('json', [affectedJson, youngJson]);
    lockJson('1.0.0');

    const updated = getSpecValue(await runSpecUpdate({ context: buildSpecCommandContext() }));

    expect(updated).toMatchObject({ youngFixes: [youngJsonFix], advisories: { affected: [] } });
    expect(listLockedVersions()).toEqual({ json: '1.0.1' });

    const drawn = drawSpecResult(updateCommand, updated);

    expect(drawn.person).toContain(`
  ▲ Skipped the minimum release age to close an advisory: 1 package
    json 1.0.1, published 3 hours ago, closes RATTLEBELL-2026-0001 (high): A crafted path escapes
    the folder it is joined to.
`);
    expect(drawn.plain).toContain(`
warning  Skipped the minimum release age to close an advisory: 1 package
  json 1.0.1, published 3 hours ago, closes RATTLEBELL-2026-0001 (high): A crafted path escapes the folder it is joined to.
`);
  });

  it('stays at once for the project that locks the yanked affected version, and waits for a new install', async () =>
  {
    publishSpecAgedPackage('json', [
      { ...affectedJson, yank: { message: 'It leaks.', yankedAt: '2025-12-31T22:00:00.000Z' } },
      youngJson,
    ]);

    const added = await runSpecAdd({ context: buildSpecCommandContext(), positionals: ['json'] });

    expect(getSpecError(added).code).toBe('release-age-unmet');

    lockJson('1.0.0');

    const updated = getSpecValue(await runSpecUpdate({ context: buildSpecCommandContext() }));

    expect(updated.youngFixes).toEqual([youngJsonFix]);
    expect(listLockedVersions()).toEqual({ json: '1.0.1' });
  });

  it('is what bell update moves to from an earlier young fix that proved incomplete', async () =>
  {
    publishSpecAgedPackage('json', [
      { ...affectedJson, yank: { message: 'It leaks.', yankedAt: '2025-12-31T22:00:00.000Z' } },
      { ...youngJson, hoursAgo: 27, advisories: [advisory] },
      { version: '1.0.2', hoursAgo: 3 },
    ]);
    lockJson('1.0.1');

    const updated = getSpecValue(await runSpecUpdate({ context: buildSpecCommandContext() }));

    expect(updated.youngFixes).toEqual([{ ...youngJsonFix, version: '1.0.2' }]);
    expect(listLockedVersions()).toEqual({ json: '1.0.2' });
  });

  it('is named by a frozen install too, also once a further advisory reaches it and the older version is yanked', async () =>
  {
    publishSpecAgedPackage('json', [
      { ...affectedJson, yank: { message: 'It leaks.', yankedAt: '2025-12-31T22:00:00.000Z' } },
      { ...youngJson, advisories: [buildSpecVersionAdvisory({ id: 'RATTLEBELL-2026-0002' })] },
    ]);
    lockJson('1.0.1');

    expect(getSpecValue(await runInstall(true)).youngFixes).toEqual([youngJsonFix]);
    expect(getSpecValue(await runInstall(null))).toMatchObject({ youngFixes: [youngJsonFix], lockfileChanged: false });
  });

  it('moves no lock of a plain install, which points to the command that does', async () =>
  {
    publishSpecAgedPackage('json', [affectedJson, youngJson]);
    lockJson('1.0.0');

    expect(getSpecValue(await runInstall(null))).toMatchObject({
      lockfileChanged: false,
      advisories: { fixCommand: 'bell audit --fix --registry https://r.test' },
      youngFixes: [],
      waitingFixes: [],
    });
  });
});

describe('a fix that waits for the minimum release age', () =>
{
  it('is named by bell update with what holds it back, in both forms of its result', async () =>
  {
    publishWaitingFix();
    lockJson('1.0.0');

    const updated = getSpecValue(await runSpecUpdate({ context: buildSpecCommandContext() }));

    expect(updated).toMatchObject({
      youngFixes: [],
      waitingFixes: [{
        name: 'json',
        version: '1.0.1',
        closedAdvisories: [advisory],
        youngVersions: [{ name: 'text', version: '1.1.0' }],
      }],
    });

    const drawn = drawSpecResult(updateCommand, updated);

    expect(drawn.person).toContain(`
  ▲ Closes an advisory, but waits for the minimum release age: 1 package
    json 1.0.1 closes RATTLEBELL-2026-0001 (high). An install takes it together with text 1.1.0,
    which is too young, from 2026-01-03T14:00:00.000Z, in 3 days.
`);
    expect(drawn.plain).toContain(`
warning  Closes an advisory, but waits for the minimum release age: 1 package
  json 1.0.1 closes RATTLEBELL-2026-0001 (high). An install takes it together with text 1.1.0, which is too young, from 2026-01-03T14:00:00.000Z, in 3 days.
`);
  });

  it('is named by bell add and by a first install', async () =>
  {
    publishWaitingFix();

    const added = getSpecValue(await runSpecAdd({ context: buildSpecCommandContext(), positionals: ['json'] }));

    expect(added.install.waitingFixes).toMatchObject([{ name: 'json', version: '1.0.1' }]);

    specWorld.lockfile = null;

    expect(getSpecValue(await runInstall(null)).waitingFixes).toMatchObject([{ name: 'json', version: '1.0.1' }]);
  });
});
