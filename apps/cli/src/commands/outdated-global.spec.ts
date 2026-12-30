import type { BellResult } from '@rattlebell/contract/errors';

import { rm } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import type { CommandContext } from '../command.ts';
import type { SpecPublishedPackage } from '../testing/published-programs.ts';
import type { OutdatedGlobalResult } from './outdated-global.ts';

import { buildSpecProgramCheck } from '@rattlebell/contract/package-document.fixtures';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import { specListedMacBuild } from '../testing/compiler-release.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import {
  addSpecPrograms,
  breakSpecRecord,
  buildSpecProgramPlatform,
  buildSpecVersionFile,
  getSpecCommandPath,
} from '../testing/kept-programs.ts';
import { setUpSpecMacPackage } from '../testing/mac-build.ts';
import { answerSpecPackage, setUpSpecPublishedPackage } from '../testing/published-programs.ts';
import { outdatedGlobalCommand } from './outdated-global.ts';

const httpFile = buildSpecVersionFile('http', '1.2.0');
const newHttpFile = buildSpecVersionFile('http', '1.3.0');
const candidateFile = buildSpecVersionFile('http', '2.0.0-rc.1');
const ioFile = buildSpecVersionFile('io', '1.0.0');

const newVersion = { version: '1.3.0', platform: buildSpecProgramPlatform([newHttpFile]) };
const candidateVersion = { version: '2.0.0-rc.1', platform: buildSpecProgramPlatform([candidateFile]) };

// 12 hours before the time of a spec.
const YOUNG = '2025-12-31T12:00:00.000Z';

type SpecContent = Parameters<SpecPublishedPackage['republish']>[0];
type SpecOtherVersions = NonNullable<SpecContent['otherVersions']>;

const buildContent = (otherVersions: SpecOtherVersions): SpecContent =>
{
  return {
    files: [httpFile, newHttpFile, candidateFile],
    programs: [httpFile.program],
    otherVersions: otherVersions,
  };
};

const runOutdated = (context: CommandContext, names: string[] = []): Promise<BellResult<OutdatedGlobalResult>> =>
{
  return outdatedGlobalCommand.run({ options: { global: true, compiler: null }, positionals: names }, context);
};

// What it lists of @acme/http, kept at the version, once the registry holds the further ones.
const listOutdated = async (params: {
  before?: SpecOtherVersions;
  argument?: string;
  after: SpecOtherVersions;
}): Promise<OutdatedGlobalResult> =>
{
  const published = await setUpSpecPublishedPackage(buildContent(params.before ?? []));

  getSpecValue(
    await addSpecPrograms({ context: published.context, argument: params.argument ?? '@acme/http@1.2.0' }),
  );
  published.republish(buildContent(params.after));

  return getSpecValue(await runOutdated(published.context));
};

describe('bell outdated -g', () =>
{
  it('lists a package with the version an update moves it to, and the commands it leaves', async () =>
  {
    const published = await setUpSpecPublishedPackage(buildContent([]));
    const { context } = published;

    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));
    published.republish(buildContent([newVersion]));

    const result = getSpecValue(await runOutdated(context));

    expect(result).toEqual({
      checkedPackageCount: 1,
      packages: [{
        kind: 'outdated',
        name: 'acme__http',
        keptVersion: '1.2.0',
        updateVersion: '1.3.0',
        hasUpdate: true,
        newestVersion: '1.3.0',
        newestRefusal: null,
        commands: [{
          name: 'http',
          path: getSpecCommandPath(context, 'http'),
          origin: 'proved',
          integrity: newHttpFile.integrity,
          change: 'updated',
        }],
        removedCommands: [],
      }],
    });
    expect(drawSpecResult(outdatedGlobalCommand, result)).toEqual({
      person: `
  Package      Kept    Update   Programs   Newest
  @acme/http   1.2.0   1.3.0    proved     1.3.0

  Next   b update -g @acme/http
`,
      plain: `Package     Kept   Update  Programs  Newest
@acme/http  1.2.0  1.3.0   proved    1.3.0
`,
    });
  });

  it('says why bell does not take the newest version yet, and suggests no update that would change nothing', async () =>
  {
    const result = await listOutdated({ after: [{ ...newVersion, publishedAt: YOUNG }] });

    expect(result.packages).toMatchObject([{
      keptVersion: '1.2.0',
      updateVersion: '1.2.0',
      hasUpdate: false,
      newestVersion: '1.3.0',
      newestRefusal: { kind: 'too-young', comesOfAgeAt: '2026-01-03T12:00:00.000Z', acceptanceRefusal: null },
    }]);

    const drawn = drawSpecResult(outdatedGlobalCommand, result);

    expect(drawn.plain).toContain(
      '@acme/http  1.2.0  1.2.0   proved    1.3.0 (proved, but younger than the minimum release age until 2026-01-03T12:00:00.000Z',
    );
    expect(drawn.person).not.toContain('Next');
  });

  it.each([
    { title: 'still checked by the platform', platform: 'pending' as const, state: 'pending' },
    { title: 'refused by the platform', platform: 'refused' as const, state: 'refused' },
  ])('names a newest version $title', async ({ platform, state }) =>
  {
    const { packages } = await listOutdated({ after: [{ version: '1.3.0', platform: platform }] });

    expect(packages).toMatchObject([{ hasUpdate: false, newestRefusal: { kind: 'not-accepted', state: state } }]);
  });

  it('says so where the newest version fits with no versions of its dependencies', async () =>
  {
    const published = await setUpSpecPublishedPackage({
      ...buildContent([candidateVersion]),
      versionFields: candidateVersion,
      otherVersions: [],
    });

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http@2.0.0-rc.1' }));

    // The one release was proved with a version of io that is yanked by now.
    published.republish({
      ...buildContent([]),
      versionFields: candidateVersion,
      otherVersions: [{
        version: '2.0.0',
        dependencies: { acme__io: '^1.0.0' },
        platform: [buildSpecProgramCheck([{ dependencies: { acme__io: '1.0.0' }, programs: [newHttpFile.program] }])],
      }],
      answers: answerSpecPackage('acme__io', [{
        version: '1.0.0',
        yank: { yankedAt: '2025-12-31T00:00:00.000Z', message: 'It leaks.' },
      }]),
    });

    const result = getSpecValue(await runOutdated(published.context));

    expect(result.packages).toMatchObject([{
      keptVersion: '2.0.0-rc.1',
      updateVersion: '2.0.0-rc.1',
      hasUpdate: false,
      newestVersion: '2.0.0',
      newestRefusal: null,
    }]);
    expect(drawSpecResult(outdatedGlobalCommand, result).plain).toContain(
      '2.0.0 (bell finds no versions of its dependencies to take it with)',
    );
  });

  it.each([
    { title: 'a newer prerelease beside a kept release', after: [candidateVersion] },
    {
      title: 'an older release and a newer prerelease beside a kept prerelease',
      before: [candidateVersion],
      argument: '@acme/http@2.0.0-rc.1',
      after: [candidateVersion, { version: '2.0.0-rc.2' }],
    },
  ])('counts no prerelease as news: $title', async ({ before, argument, after }) =>
  {
    const result = await listOutdated({
      ...(before === undefined ? {} : { before: before }),
      ...(argument === undefined ? {} : { argument: argument }),
      after: after,
    });

    expect(result).toEqual({ checkedPackageCount: 1, packages: [] });
    expect(drawSpecResult(outdatedGlobalCommand, result).plain).toBe('Every listed package is on its newest version\n');
  });

  it('lists a package whose commands would change at the same version', async () =>
  {
    const published = await setUpSpecPublishedPackage(buildContent([]));

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));
    await rm(getSpecCommandPath(published.context, 'http'));

    const result = getSpecValue(await runOutdated(published.context));

    expect(result.packages).toMatchObject([{
      keptVersion: '1.2.0',
      updateVersion: '1.2.0',
      hasUpdate: true,
      newestVersion: '1.2.0',
      commands: [{ change: 'restored' }],
    }]);
    expect(drawSpecResult(outdatedGlobalCommand, result).plain).toContain('1.2.0  1.2.0 (its commands change)  proved');
  });

  it('checks each package for itself, exits with 1 for one whose update would fail, and shows both', async () =>
  {
    const published = await setUpSpecPublishedPackage({
      ...buildContent([]),
      files: [httpFile, ioFile],
      answers: answerSpecPackage('acme__io', [{ version: '1.0.0', platform: buildSpecProgramPlatform([ioFile]) }]),
    });

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));
    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/io' }));
    published.republish(buildContent([newVersion]));
    await breakSpecRecord(published, 'acme__io');

    const run = await runSpecBellInContext(published.context, ['outdated', '-g']);

    expect(run.exitStatus).toBe(1);
    expect(run.stdout).toMatch(
      /^Package .+\n@acme\/http {2}1\.2\.0 .+\nAn update of @acme\/io would fail\n {2}The record of /u,
    );

    const jsonRun = await runSpecBellInContext(published.context, ['outdated', '-g', '--json']);

    expect(JSON.parse(jsonRun.stdout)).toMatchObject({
      ok: true,
      result: { packages: [{ kind: 'outdated' }, { kind: 'failed', name: 'acme__io', keptVersion: null }] },
    });
    expect((await runSpecBellInContext(published.context, ['outdated', '-g', '@acme/http'])).exitStatus).toBe(0);
  });

  it('refuses a name nothing is kept of, and asks the registry for nothing', async () =>
  {
    const published = await setUpSpecPublishedPackage(buildContent([]));

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));

    const requestCount = published.registry.requests.length;

    expect(getSpecError(await runOutdated(published.context, ['@acme/http', '@acme/other']))).toEqual({
      code: 'not-found',
      message: 'No program of @acme/other is kept; the kept packages are: @acme/http.',
      fix:
        'Run `bell outdated -g [--compiler <folder>] [<name>...]` again with only names of kept packages: @acme/http.',
    });
    expect(published.registry.requests).toHaveLength(requestCount);
  });

  it('says so where nothing is kept', async () =>
  {
    const { context } = await setUpSpecPublishedPackage(buildContent([]));

    expect(drawSpecResult(outdatedGlobalCommand, getSpecValue(await runOutdated(context))).plain).toBe(
      'No programs are kept. `bell add -g <name>` keeps those of a package\n',
    );
  });

  it('says on a Mac that the programs an update would build are tested, not proved, and builds none', async () =>
  {
    const { published, context, proofSystem } = await setUpSpecMacPackage({
      file: httpFile,
      builtText: '#!/bin/sh\necho built\n',
    });

    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));

    expect(getSpecValue(await runOutdated(context)).packages).toEqual([]);

    published.republish({ ...buildContent([newVersion]), toolchains: [specListedMacBuild] });

    const result = getSpecValue(await runOutdated(context));

    expect(result.packages).toMatchObject([{
      updateVersion: '1.3.0',
      commands: [{ name: 'http', origin: 'built', integrity: null, change: 'updated' }],
    }]);
    expect(drawSpecResult(outdatedGlobalCommand, result).plain).toContain(
      '@acme/http  1.2.0  1.3.0   tested, not proved  1.3.0',
    );
    expect(proofSystem.buildRuns).toHaveLength(1);
  });
});
