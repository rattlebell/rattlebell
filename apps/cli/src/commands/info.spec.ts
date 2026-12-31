import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { VersionCheckState } from '@rattlebell/contract/checks';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageDocument, PackageVersion } from '@rattlebell/contract/package-document';
import type { SpecPackageVersionParams } from '@rattlebell/contract/package-document.fixtures';
import type { PackageVisibility } from '@rattlebell/contract/routes/publish';

import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { formatCompilerKey } from '@rattlebell/contract/compilers';
import {
  buildSpecAcceptedCheck,
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  buildSpecProgramCheck,
  buildSpecServedProgram,
  buildSpecVersionAdvisory,
  buildSpecWithheldProgram,
  specCompiler,
  specDeprecation,
  specOtherCompiler,
} from '@rattlebell/contract/package-document.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';

import type { CommandContext } from '../command.ts';
import type { InfoResult } from './info.ts';

import { buildPrivatePackageHint } from '../private-packages/missing-package.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  buildRecordingSpecContext,
  countTerminalWrites,
  listSpecNoticeTexts,
  SPEC_LOGIN_CALL,
} from '../testing/command-context.ts';
import { specLockedRelease, specLockedTestingRelease } from '../testing/compiler-release.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { buildSpecAgedPackageDocument } from '../testing/package-documents.ts';
import {
  buildSpecCrateManifest,
  buildSpecRegistryEntry,
  specAppLockfile,
  specAppManifest,
} from '../testing/project-crates.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { infoCommand } from './info.ts';

const INTEGRITY = `sha256-${'A'.repeat(43)}=`;

const buildInfoVersion = (
  params: Omit<SpecPackageVersionParams, 'name' | 'integrity' | 'publishedAt'>,
): PackageVersion =>
{
  return buildSpecPackageVersion({
    name: 'acme__file_path',
    integrity: INTEGRITY,
    publishedAt: '2026-01-01T00:00:00.000Z',
    ...params,
  });
};

const buildInfoDocument = (versions: PackageVersion[]): PackageDocument =>
{
  return buildSpecPackageDocumentFromVersions({ name: 'acme__file_path', versions: versions });
};

const document = buildInfoDocument([
  buildInfoVersion({ version: '1.2.3', repository: 'https://github.com/acme/file_path', keywords: ['path', 'file'] }),
]);

const downloads = {
  weeklyDownloads: 1234,
  weeklyVersionDownloads: { '1.2.3': 1234 },
  dailyDownloads: [{ day: '2026-01-01', downloads: 1234 }],
};

const DOCUMENT_URL = 'https://r.test/api/v1/packages/acme__file_path/document';
const DOWNLOADS_URL = 'https://r.test/api/v1/packages/acme__file_path/downloads';

// The version of the document at the time of the specs, which is the time it was published.
const youngVersion = { version: '1.2.3', comesOfAgeAt: '2026-01-04T00:00:00.000Z', remainingMs: 259_200_000 };

// A context whose run read that every package lives there; null for one that read nothing, as offline.
const withSpecVisibility = (context: CommandContext, visibility: PackageVisibility | null): CommandContext =>
{
  return { ...context, registryReading: { ...context.registryReading, findVisibility: () => visibility } };
};

const runInfo = async (positionals: string[], answers: Response[], cwd = '/project'): Promise<{
  outcome: Awaited<ReturnType<typeof infoCommand.run>>;
  requestedUrls: string[];
  noticeTexts: string[];
}> =>
{
  const spec = buildRecordingSpecContext({ cwd: cwd, answers: answers });
  const outcome = await infoCommand.run(
    { options: { stats: false }, positionals: positionals },
    withSpecVisibility(spec.context, 'public'),
  );

  return {
    outcome: outcome,
    requestedUrls: spec.requestedUrls,
    noticeTexts: listSpecNoticeTexts(spec.reportedEvents),
  };
};

describe('bell info', () =>
{
  const exact = '@acme/file_path@1.2.3';
  const refused = buildInfoDocument([
    buildInfoVersion({ version: '1.2.3', platform: 'refused' }),
    buildInfoVersion({ version: '1.4.0', platform: 'accepted' }),
  ]);
  const latest = {
    name: 'acme__file_path',
    version: '1.2.3',
    compiler: specCompiler,
    queuedAt: '2026-01-01T00:00:00.000Z',
    progress: 'queued',
  };
  const checkUrl = `https://r.test/api/v1/packages/acme__file_path/versions/1.2.3/checks/${
    encodeURIComponent(formatCompilerKey(specCompiler))
  }`;

  it('shows the latest refusal of one version, with the goal, its place and the unlisted count', async () =>
  {
    const finished = {
      ...latest,
      progress: 'finished',
      finishedAt: '2026-01-01T00:00:10.000Z',
      dependencies: {},
      answer: {
        state: 'refused',
        cause: {
          kind: 'goals-unproved',
          goalCount: 3,
          goals: [{
            place: { path: 'src/lib.rt', line: 12, column: 5 },
            functionName: 'sum_positive',
            message: 'postcondition might not hold',
          }],
        },
      },
      provenance: null,
      checkerImage: null,
    };
    const run = await runInfo([exact], [Response.json(refused), Response.json(downloads), Response.json(finished)]);
    const info = getSpecValue(run.outcome);
    const text = drawSpecResult(infoCommand, info).plain;

    expect(run.requestedUrls).toEqual([DOCUMENT_URL, DOWNLOADS_URL, checkUrl]);
    expect(info.document.versions.map((version) => version.version)).toEqual(['1.2.3']);
    expect(info.tooYoung).toEqual([youngVersion]);
    expect(info).toMatchObject({ versionDetail: { version: '1.2.3', latestCheck: finished } });
    expect(text).toContain('src/lib.rt:12:5 in sum_positive');
    expect(text).toContain('postcondition might not hold');
    expect(text).toContain('2 more goals not listed');
    expect(text).not.toContain('Newest');
    expect(text).not.toContain('1.4.0');
  });

  it('keeps the listed verdict distinct from a later run still in the queue', async () =>
  {
    const run = await runInfo(['acme__file_path@1.2.3'], [
      Response.json(refused),
      Response.json(downloads),
      Response.json(latest),
    ]);
    const text = drawSpecResult(infoCommand, getSpecValue(run.outcome)).plain;

    expect(text).toContain('refused');
    expect(text).toContain('queued');
  });

  it.each([
    new Response('temporarily unavailable', { status: 503 }),
    Response.json({ ...latest, name: 'other' }),
    Response.json({ ...latest, version: '1.0.0' }),
    Response.json({ ...latest, compiler: specOtherCompiler }),
  ])('retains the document without a detail that failed to load or belongs to another check %#', async (answer) =>
  {
    const run = await runInfo([exact], [Response.json(refused), Response.json(downloads), answer]);

    expect(getSpecValue(run.outcome)).toMatchObject({ versionDetail: { version: '1.2.3', latestCheck: null } });
    expect(run.noticeTexts).toHaveLength(1);
  });

  it('asks for no check when the version has none', async () =>
  {
    const unchecked = buildInfoDocument([buildInfoVersion({ version: '1.2.3', platform: 'not-checked' })]);
    const run = await runInfo([exact], [Response.json(unchecked), Response.json(downloads)]);

    expect(getSpecValue(run.outcome)).toMatchObject({ versionDetail: { version: '1.2.3', latestCheck: null } });
    expect(run.requestedUrls).toEqual([DOCUMENT_URL, DOWNLOADS_URL]);
    expect(run.noticeTexts).toEqual([]);
  });

  it('names the missing version and suggests listing the package', async () =>
  {
    const run = await runInfo(['@acme/file_path@2.0.0'], [Response.json(refused), Response.json(downloads)]);

    expect(getSpecError(run.outcome).code).toBe('version-unsatisfied');
    expect(getSpecError(run.outcome).message).toContain('@acme/file_path@2.0.0');
    expect(getSpecError(run.outcome).fix).toContain('bell info --registry https://r.test @acme/file_path');
    expect(run.requestedUrls).toEqual([DOCUMENT_URL, DOWNLOADS_URL]);
  });

  it('refuses a range without asking the registry', async () =>
  {
    const run = await runInfo(['@acme/file_path@^1.0.0'], []);

    expect(getSpecError(run.outcome).code).toBe('invalid-request');
    expect(run.requestedUrls).toEqual([]);
  });

  it('uses the check that decides the listed state even with a newer pending one', async () =>
  {
    const several = buildInfoDocument([buildInfoVersion({
      version: '1.2.3',
      platform: [{ compiler: specOtherCompiler, state: 'refused' }, { compiler: specCompiler, state: 'pending' }],
    })]);
    const run = await runInfo([exact], [
      Response.json(several),
      Response.json(downloads),
      Response.json({ ...latest, compiler: specOtherCompiler }),
    ]);

    expect(run.requestedUrls.at(-1)).toContain(encodeURIComponent(formatCompilerKey(specOtherCompiler)));
    expect(run.noticeTexts).toEqual([]);
  });

  it('shows a running check for a version without a verdict', async () =>
  {
    const pending = buildInfoDocument([buildInfoVersion({ version: '1.2.3', platform: 'pending' })]);
    const run = await runInfo([exact], [
      Response.json(pending),
      Response.json(downloads),
      Response.json({ ...latest, progress: 'running', startedAt: latest.queuedAt, dependencies: {} }),
    ]);

    expect(drawSpecResult(infoCommand, getSpecValue(run.outcome)).plain).toContain('running');
    expect(run.requestedUrls.at(-1)).toBe(checkUrl);
  });

  it('uses the recorded verdict alone offline', async () =>
  {
    const spec = buildRecordingSpecContext({
      cwd: '/project',
      answers: [Response.json(refused), Response.json(downloads)],
    });
    const info = getSpecValue(
      await infoCommand.run({ options: { stats: false }, positionals: [exact] }, {
        ...withSpecVisibility(spec.context, null),
        offline: { getOldestLoadTime: () => null },
      }),
    );

    expect(info.versionDetail).toEqual({ version: '1.2.3', latestCheck: null });
    expect(info.visibility).toBeNull();
    expect(drawSpecResult(infoCommand, info).plain).toContain('refused');
    expect(drawSpecResult(infoCommand, info).plain).not.toContain('Visibility');
    expect(spec.requestedUrls).toEqual([DOCUMENT_URL, DOWNLOADS_URL]);
    expect(listSpecNoticeTexts(spec.reportedEvents)).toEqual([]);
  });

  it.each(['@acme/file_path', 'acme__file_path', '@Acme/File_Path'])(
    'asks the registry for %s as acme__file_path and answers its document with its weekly downloads',
    async (name) =>
    {
      const run = await runInfo([name], [Response.json(document), Response.json(downloads)]);

      expect(run.outcome).toEqual({
        success: true,
        value: {
          document: document,
          visibility: 'public',
          servesAdvisories: true,
          weeklyDownloads: 1234,
          tooYoung: [youngVersion],
        },
      });
      expect(run.requestedUrls).toEqual([DOCUMENT_URL, DOWNLOADS_URL]);
    },
  );

  it.each([
    [
      'a registry that predates the route',
      Response.json({ code: 'not-found', message: 'No route.', fix: 'Check the path.' }, { status: 404 }),
    ],
    ['an answer that is no BellError', new Response('<html></html>', { status: 502 })],
    ['an answer the schema refuses', Response.json({ weekly: 3 })],
  ])('answers the document without weekly downloads for %s', async (_case, downloadsAnswer) =>
  {
    const run = await runInfo(['acme__file_path'], [Response.json(document), downloadsAnswer]);

    expect(run.outcome).toEqual({
      success: true,
      value: {
        document: document,
        visibility: 'public',
        servesAdvisories: true,
        weeklyDownloads: null,
        tooYoung: [youngVersion],
      },
    });
  });

  it('lists no advisories for a version the registry sends none for, and says that it does not serve them', async () =>
  {
    const advisory = buildSpecVersionAdvisory();
    const mixed = buildInfoDocument([
      buildInfoVersion({ version: '1.0.0', advisories: null }),
      buildInfoVersion({ version: '1.1.0', advisories: [advisory] }),
    ]);
    const run = await runInfo(['acme__file_path'], [Response.json(mixed), Response.json(downloads)]);

    expect(run.outcome).toMatchObject({
      success: true,
      value: {
        document: { versions: [{ version: '1.0.0', advisories: [] }, { version: '1.1.0', advisories: [advisory] }] },
        servesAdvisories: false,
      },
    });
  });

  it.each([
    { label: 'the hours of the project', settings: { minimumReleaseAgeHours: 1 }, remainingMs: 3_600_000 },
    { label: 'an exclusion of the project', settings: { minimumReleaseAgeExclude: ['acme__*'] }, remainingMs: null },
  ])('counts the age of a version by $label it runs in', async (example) =>
  {
    const folderPath = await createTemporaryFolder();

    await writeFile(
      join(folderPath, 'rattlebell.json'),
      JSON.stringify({
        name: 'app',
        version: '0.1.0',
        description: 'A project.',
        license: 'MIT',
        ...example.settings,
      }),
    );

    const run = await runInfo(['acme__file_path'], [Response.json(document), Response.json(downloads)], folderPath);

    expect(run.outcome).toMatchObject({
      success: true,
      value: {
        tooYoung: example.remainingMs === null ? [] : [{ version: '1.2.3', remainingMs: example.remainingMs }],
      },
    });
    expect(run.noticeTexts).toEqual([]);
  });

  it('counts with the default in a project whose rattlebell.json it cannot read, and says so', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await writeFile(join(folderPath, 'rattlebell.json'), '{ "not": "a manifest" ');

    const run = await runInfo(['acme__file_path'], [Response.json(document), Response.json(downloads)], folderPath);

    expect(run.outcome).toMatchObject({ success: true, value: { tooYoung: [youngVersion] } });
    expect(run.noticeTexts).toHaveLength(1);
    expect(run.noticeTexts[0]).toContain('The minimum release age counts as 72 hours here, the default.');
  });

  it.each([
    {
      title: 'the version behind a young fix alone',
      argument: 'acme__file_path',
      fixAdvisories: [],
      tooYoung: ['1.0.2'],
    },
    { title: 'no young fix a call names', argument: 'acme__file_path@1.0.1', fixAdvisories: [], tooYoung: [] },
    {
      title: 'every young version where the registry sends no word on advisories',
      argument: 'acme__file_path',
      fixAdvisories: null,
      tooYoung: ['1.0.1', '1.0.2'],
    },
  ])('lists $title as too young', async ({ argument, fixAdvisories, tooYoung }) =>
  {
    const affected = buildSpecAgedPackageDocument({
      name: 'acme__file_path',
      now: new Date('2026-01-01T00:00:00.000Z'),
      versions: [
        { version: '1.0.0', advisories: [buildSpecVersionAdvisory()] },
        { version: '1.0.1', hoursAgo: 3, advisories: fixAdvisories },
        { version: '1.0.2', hoursAgo: 2, advisories: fixAdvisories },
      ],
    });
    const run = await runInfo([argument], [
      Response.json(affected),
      Response.json(downloads),
      Response.json({ ...latest, version: '1.0.1' }),
    ]);

    expect(getSpecValue(run.outcome).tooYoung.map(({ version }) => version)).toEqual(tooYoung);
  });

  it.each([
    {
      title: 'takes the fix of the yanked version the project locks as no young one',
      lockfileText: JSON.stringify({
        formatVersion: 2,
        packages: { acme__file_path: buildSpecRegistryEntry([], '1.0.0') },
      }),
      tooYoung: [],
      noticeTexts: [],
    },
    {
      title: 'judges without a lockfile it cannot read, and says so',
      lockfileText: '{ "not": "a lockfile" ',
      tooYoung: ['1.0.1'],
      noticeTexts: [
        expect.stringMatching(
          /^The minimum release age counts here as in a project without a lockfile\. .*is not JSON/u,
        ) as unknown,
      ],
    },
  ])('$title', async ({ lockfileText, tooYoung, noticeTexts }) =>
  {
    const folderPath = await createTemporaryFolder();

    await writeFolderFiles(folderPath, {
      'rattlebell.json': JSON.stringify(
        buildSpecCrateManifest({ name: 'app', dependencies: { acme__file_path: '^1.0.0' } }),
      ),
      'rattlebell.lock': lockfileText,
    });

    const yankedAffected = buildSpecAgedPackageDocument({
      name: 'acme__file_path',
      now: new Date('2026-01-01T00:00:00.000Z'),
      versions: [
        {
          version: '1.0.0',
          advisories: [buildSpecVersionAdvisory()],
          yank: { message: 'Use 1.0.1.', yankedAt: '2025-12-31T22:00:00.000Z' },
        },
        { version: '1.0.1', hoursAgo: 3 },
      ],
    });
    const run = await runInfo(
      ['acme__file_path'],
      [Response.json(yankedAffected), Response.json(downloads)],
      folderPath,
    );

    expect(getSpecValue(run.outcome).tooYoung.map(({ version }) => version)).toEqual(tooYoung);
    expect(run.noticeTexts).toEqual(noticeTexts);
  });

  it('judges a young fix by its check with the compiler the project locks', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await writeFolderFiles(folderPath, {
      'rattlebell.json': JSON.stringify(specAppManifest),
      'rattlebell.lock': JSON.stringify({ formatVersion: 2, ...specAppLockfile }),
    });

    const refusedByLocked = buildSpecAgedPackageDocument({
      name: 'acme__file_path',
      now: new Date('2026-01-01T00:00:00.000Z'),
      versions: [
        { version: '1.0.0', advisories: [buildSpecVersionAdvisory()] },
        {
          version: '1.0.1',
          hoursAgo: 3,
          platform: [
            { compiler: specLockedRelease.compiler, state: 'refused' },
            // Newer, so it decides for a reader without a pin.
            buildSpecAcceptedCheck([{}], specLockedTestingRelease.compiler),
          ],
        },
      ],
    });
    const run = await runInfo(
      ['acme__file_path'],
      [Response.json(refusedByLocked), Response.json(downloads)],
      folderPath,
    );

    expect(getSpecValue(run.outcome).tooYoung.map(({ version }) => version)).toEqual(['1.0.1']);
  });

  it('lists no yanked and no unpublished version as too young', async () =>
  {
    const held = buildInfoDocument([
      buildInfoVersion({ version: '1.0.0', state: 'unpublished' }),
      buildInfoVersion({
        version: '1.1.0',
        yank: { message: 'Corrupts paths on Windows.', yankedAt: '2026-01-01T00:00:00.000Z' },
      }),
    ]);
    const run = await runInfo(['acme__file_path'], [Response.json(held), Response.json(downloads)]);

    expect(run.outcome).toMatchObject({ success: true, value: { tooYoung: [] } });
  });

  it('adds similar names to the fix of a missing package, searching by name alone', async () =>
  {
    const error = { code: 'not-found', message: 'No package acme__file_path.', fix: 'Check the name.' };
    const listing = {
      name: 'acme__file_paths',
      owner: 'acme',
      description: 'Paths of files.',
      latestVersion: '1.2.3',
      latestVersionCheckState: 'accepted',
      starCount: 0,
      updatedAt: '2026-01-01T00:00:00.000Z',
      weeklyDownloads: 42,
    };
    const run = await runInfo([exact], [
      Response.json(error, { status: 404 }),
      Response.json(error, { status: 404 }),
      Response.json({
        packages: [{ ...listing, name: 'other' }],
        similarPackages: [listing, { ...listing, name: 'acme__file_path' }, listing, { ...listing, name: 'file_path' }],
        nextCursor: null,
      }),
    ]);

    expect(getSpecError(run.outcome)).toEqual({
      ...error,
      fix: `Check the name. ${buildPrivatePackageHint(SPEC_LOGIN_CALL)} Did you mean @acme/file_paths or file_path?`,
    });
    expect(run.requestedUrls).toEqual([
      DOCUMENT_URL,
      DOWNLOADS_URL,
      'https://r.test/api/v1/package-search?query=acme__file_path',
    ]);
  });

  it.each([
    ['no similar name', Response.json({ packages: [], similarPackages: [], nextCursor: null })],
    [
      'an older registry',
      Response.json({ code: 'not-found', message: 'No route.', fix: 'Check the URL.' }, { status: 404 }),
    ],
    ['an invalid answer', Response.json({})],
  ])('keeps the original error with %s from the search', async (_title, answer) =>
  {
    const error = { code: 'not-found', message: 'No package acme__file_path.', fix: 'Check the name.' };
    const run = await runInfo(['@acme/file_path'], [
      Response.json(error, { status: 404 }),
      Response.json(downloads),
      answer,
    ]);

    expect(run.outcome).toEqual({
      success: false,
      error: { ...error, fix: `Check the name. ${buildPrivatePackageHint(SPEC_LOGIN_CALL)}` },
    });
    expect(run.requestedUrls).toHaveLength(3);
  });

  it('skips the search offline or when the registry refused the request', async () =>
  {
    for (const offline of [true, false])
    {
      const error = offline
        ? { code: 'not-found', message: 'No package.', fix: 'Check the name.' }
        : { code: 'unauthenticated', message: 'No access.', fix: 'Log in.' };
      const spec = buildRecordingSpecContext({
        cwd: '/project',
        answers: [Response.json(error, { status: offline ? 404 : 401 }), Response.json(downloads)],
      });
      const outcome = await infoCommand.run({ options: { stats: false }, positionals: [exact] }, {
        ...spec.context,
        offline: offline ? { getOldestLoadTime: () => null } : null,
      });

      expect(getSpecError(outcome)).toEqual({
        ...error,
        fix: offline ? `Check the name. ${buildPrivatePackageHint(SPEC_LOGIN_CALL)}` : 'Log in.',
      });
      expect(spec.requestedUrls).toEqual([DOCUMENT_URL, DOWNLOADS_URL]);
    }
  });

  it('refuses a name parsePackageDisplayName refuses as invalid-package-name, and calls no route', async () =>
  {
    const run = await runInfo(['file-path'], []);

    expect(run.outcome.success ? null : run.outcome.error.code).toBe('invalid-package-name');
    expect(run.outcome.success ? null : run.outcome.error.message).toContain('file-path');
    expect(run.requestedUrls).toEqual([]);
  });

  it.each([
    [[], 'none'],
    [['serde', 'file_path'], 'serde file_path'],
  ])('refuses %j as invalid-request with the usage, and calls no route', async (positionals, named) =>
  {
    const run = await runInfo(positionals, []);
    const error = run.outcome.success ? null : run.outcome.error;

    expect(error?.code).toBe('invalid-request');
    expect(error?.message).toContain(named);
    expect(error?.fix).toContain('bell info <name>');
    expect(run.requestedUrls).toEqual([]);
  });

  it('writes nothing to the terminal', async () =>
  {
    const writes = await countTerminalWrites(() =>
    {
      return runInfo(['acme__file_path'], [Response.json(document), Response.json(downloads)]);
    });

    expect(writes).toBe(0);
  });
});

describe('bell info --stats', () =>
{
  const score = {
    state: 'scored',
    version: '1.2.0',
    score: 87,
    scoreTenths: 874,
    measuredAt: '2026-01-01T00:00:00.000Z',
    dimensions: [{ dimension: 'terminates', level: 'good' }],
    contractCoverage: 'good',
    trustBase: 'nothing-assumed',
    misleadingContracts: 'none-found',
    stability: 'stable',
  };
  const input = { options: { stats: true }, positionals: ['@acme/file_path'] };
  const unavailable = (): Response =>
    Response.json({
      code: 'not-found',
      message: 'No such route.',
      fix: 'Try again later.',
    }, { status: 404 });

  it('names the version that earned the score and keeps its measurements even for a different exact version', async () =>
  {
    const versions = buildInfoDocument([
      buildInfoVersion({ version: '1.2.0' }),
      buildInfoVersion({ version: '1.2.3', platform: 'not-checked' }),
    ]);
    const spec = buildRecordingSpecContext({
      cwd: '/project',
      answers: [
        Response.json(versions),
        Response.json(downloads),
        Response.json(score),
        Response.json({ starCount: 1234 }),
      ],
    });
    const info = getSpecValue(
      await infoCommand.run({
        ...input,
        positionals: ['@acme/file_path@1.2.3'],
      }, spec.context),
    );

    expect(spec.requestedUrls).toEqual([
      DOCUMENT_URL,
      DOWNLOADS_URL,
      'https://r.test/api/v1/packages/acme__file_path/score',
      'https://r.test/api/v1/packages/acme__file_path/stars',
    ]);
    expect(info.stats).toEqual({ score: score, bellCount: 1234, starCount: 1234 });
    expect(info.versionDetail?.version).toBe('1.2.3');
    const drawn = drawSpecResult(infoCommand, info);

    for (const text of [drawn.plain, drawn.person])
    {
      expect(text).toMatch(/Contract score +87\.4 \(1\.2\.0\)/u);
      expect(text).toMatch(/Package bells +1,234/u);
    }
  });

  it.each([
    { reading: { state: 'not-scored' }, text: 'not scored yet' },
    { reading: { state: 'no-public-functions', version: '1.2.3' }, text: 'no public functions (1.2.3)' },
    { reading: { ...score, score: 0, scoreTenths: 0 }, text: '0.0 (1.2.0)' },
    { reading: { ...score, score: 100, scoreTenths: 1000 }, text: '100.0 (1.2.0)' },
  ])('shows $text even if the registry has no stars route', async ({ reading, text }) =>
  {
    const spec = buildRecordingSpecContext({
      cwd: '/project',
      answers: [Response.json(document), Response.json(downloads), Response.json(reading), unavailable()],
    });
    const info = getSpecValue(await infoCommand.run(input, spec.context));
    const plain = drawSpecResult(infoCommand, info).plain;

    expect(info.stats).toEqual({ score: reading, bellCount: null, starCount: null });
    expect(plain).toContain(text);
    expect(plain).toMatch(/Package bells +unavailable/u);
  });

  it('keeps zero bells when the score cannot be read', async () =>
  {
    const spec = buildRecordingSpecContext({
      cwd: '/project',
      answers: [Response.json(document), Response.json(downloads), unavailable(), Response.json({ starCount: 0 })],
    });
    const info = getSpecValue(await infoCommand.run(input, spec.context));

    expect(info.stats).toEqual({ score: null, bellCount: 0, starCount: 0 });
    expect(drawSpecResult(infoCommand, info).plain).toMatch(/Package bells +0\n/u);
  });

  it('marks a private package, and names neither downloads nor bells, which it does not have', async () =>
  {
    const spec = buildRecordingSpecContext({
      cwd: '/project',
      answers: [Response.json(document), Response.json(score)],
    });
    const context = withSpecVisibility(spec.context, 'private');
    // The reading client answers these calls itself for a private package.
    const refuseCall = (): Promise<BellResult<never>> =>
    {
      return Promise.resolve({
        success: false,
        error: { code: 'invalid-request', message: 'A private package has none.', fix: '' },
      });
    };
    const info = getSpecValue(
      await infoCommand.run(input, {
        ...context,
        registry: {
          ...context.registry,
          downloads: { ...context.registry.downloads, getPackageDownloads: refuseCall },
          stars: { ...context.registry.stars, getPackageStars: refuseCall },
        },
      }),
    );

    expect(spec.requestedUrls).toEqual([DOCUMENT_URL, 'https://r.test/api/v1/packages/acme__file_path/score']);
    expect(info).toMatchObject({
      visibility: 'private',
      weeklyDownloads: null,
      stats: { score: score, bellCount: null, starCount: null },
    });
    const drawn = drawSpecResult(infoCommand, info);

    for (const text of [drawn.plain, drawn.person])
    {
      expect(text).toMatch(/Owner +acme\n +Visibility +private\n|Owner +acme\nVisibility +private\n/u);
      expect(text).toMatch(/Contract score +87\.4/u);
      expect(text).not.toMatch(/downloads|bells|unavailable/u);
    }
  });

  it('does not request the optional readings offline', async () =>
  {
    const spec = buildRecordingSpecContext({
      cwd: '/project',
      answers: [Response.json(document), Response.json(downloads)],
    });
    const info = getSpecValue(
      await infoCommand.run(input, {
        ...spec.context,
        offline: { getOldestLoadTime: () => null },
      }),
    );

    expect(info.stats).toEqual({ score: null, bellCount: null, starCount: null });
    expect(spec.requestedUrls).toEqual([DOCUMENT_URL, DOWNLOADS_URL]);
  });
});

const drawInfo = (
  versions: PackageVersion[],
  result: Partial<Pick<InfoResult, 'weeklyDownloads' | 'tooYoung' | 'versionDetail'>> = {},
): ReturnType<typeof drawSpecResult> =>
{
  return drawSpecResult(infoCommand, {
    document: {
      ...buildInfoDocument(versions),
      versions: versions.map((version) => ({ ...version, advisories: version.advisories ?? [] })),
    },
    visibility: 'public',
    servesAdvisories: true,
    weeklyDownloads: null,
    tooYoung: [],
    ...result,
  });
};

describe('what bell info shows', () =>
{
  const tool = buildSpecServedProgram({ name: 'serve' });
  const missing = buildSpecWithheldProgram({ name: 'migrate', cause: { kind: 'file-missing' } });
  const blocked = buildSpecWithheldProgram({ name: 'halt', cause: { kind: 'blocked', message: 'Taken back.' } });
  const programVersion = buildInfoVersion({
    version: '1.0.0',
    dependencies: { io: '^1.0.0' },
    platform: [buildSpecProgramCheck([
      { dependencies: { io: '1.0.0' }, programs: [tool, missing, blocked] },
      { dependencies: { io: '1.1.0' }, programs: [tool] },
    ])],
  });

  it('distinguishes proved programs, local builds and withheld files across accepted combinations', () =>
  {
    const drawn = drawInfo([programVersion]);

    for (const text of [drawn.plain, drawn.person])
    {
      expect(text).toMatch(/Program +Target +Source +Combinations/u);
      expect(text).toMatch(/serve +x86-64 Linux +proved file +2 of 2/u);
      expect(text).toMatch(/serve +macOS on Apple silicon +local build +2 of 2/u);
      expect(text).toMatch(/migrate +x86-64 Linux +withheld +1 of 2/u);
      expect(text).toMatch(/migrate +macOS on Apple silicon +local build +1 of 2/u);
      expect(text).toMatch(/halt +x86-64 Linux +blocked +1 of 2/u);
      expect(text).not.toMatch(/halt +macOS/u);
      expect(text.match(/serve +x86-64 Linux/gu)).toHaveLength(1);
    }
  });

  it('only shows programs of the version in the heading, including an exact older version', () =>
  {
    const latest = buildInfoVersion({ version: '1.2.0' });
    const exact = drawInfo([programVersion], { versionDetail: { version: programVersion.version, latestCheck: null } });

    expect(drawInfo([programVersion, latest]).plain).not.toContain('serve');
    expect(exact.plain).toContain('serve');
    expect(drawInfo([latest]).plain).not.toContain('Program');
  });

  it('uses the check that counts for the version, even when an older check listed programs', () =>
  {
    const version = buildInfoVersion({
      version: '2.0.0',
      platform: [
        buildSpecProgramCheck([{ dependencies: {}, programs: [tool] }], specOtherCompiler),
        buildSpecProgramCheck([{ dependencies: {}, programs: [missing] }]),
      ],
    });

    const { plain } = drawInfo([version]);
    expect(plain).toContain('migrate');
    expect(plain).not.toContain('serve');
    expect(plain).not.toContain('Combinations');
  });

  it('offers no builds for unknown reasons for withholding a file, or where the registry blocked another target', () =>
  {
    const version = buildInfoVersion({
      version: '2.0.0',
      platform: [buildSpecProgramCheck([{
        dependencies: {},
        programs: [
          buildSpecWithheldProgram({ name: 'unknown', cause: null }),
          blocked,
          buildSpecServedProgram({ name: 'halt', target: 'aarch64-darwin' }),
        ],
      }])],
    });

    const { plain } = drawInfo([version]);
    expect(plain).toMatch(/unknown +x86-64 Linux +withheld/u);
    expect(plain).toMatch(/halt +macOS on Apple silicon +blocked/u);
    expect(plain).not.toContain('local build');
    expect(plain).not.toContain('proved file');
  });

  it('does not present a yanked or unpublished version as a source of programs', () =>
  {
    const versionDetail = { version: programVersion.version, latestCheck: null };
    const yank = { yankedAt: '2026-02-01T00:00:00.000Z', message: 'Use another version.' };

    expect(drawInfo([{ ...programVersion, yank: yank }], { versionDetail: versionDetail }).plain).not.toContain(
      'serve',
    );
    expect(drawInfo([{ ...programVersion, state: 'unpublished' }], { versionDetail: versionDetail }).plain).not
      .toContain('serve');
  });

  it('names the facts of the newest published version, before a table of every version', () =>
  {
    const versions = [
      buildInfoVersion({ version: '1.0.0', repository: 'https://example.com/old', keywords: ['old'] }),
      buildInfoVersion({
        version: '1.2.0',
        repository: 'https://github.com/acme/file_path',
        keywords: ['path', 'file'],
      }),
      buildInfoVersion({ version: '1.3.0', state: 'unpublished', repository: 'https://example.com/pulled' }),
    ];

    expect(drawInfo(versions, { weeklyDownloads: 1234567 })).toEqual({
      person: `
  @acme/file_path

  Owner              acme
  Newest             1.2.0
  Repository         https://github.com/acme/file_path
  Keywords           path, file
  Weekly downloads   1,234,567

  Version   State         Published    Publisher   Platform check
  1.0.0     published     2026-01-01   -           accepted
  1.2.0     published     2026-01-01   -           accepted
  1.3.0     unpublished   2026-01-01   -           accepted
`,
      plain: `@acme/file_path
Owner             acme
Newest            1.2.0
Repository        https://github.com/acme/file_path
Keywords          path, file
Weekly downloads  1,234,567
Version  State        Published                 Publisher  Platform check
1.0.0    published    2026-01-01T00:00:00.000Z  -          accepted
1.2.0    published    2026-01-01T00:00:00.000Z  -          accepted
1.3.0    unpublished  2026-01-01T00:00:00.000Z  -          accepted
`,
    });
  });

  it('names the repository and the keywords of the newest version that is not yanked, as the package page does', () =>
  {
    const yanked = buildInfoVersion({
      version: '1.3.0',
      repository: 'https://example.com/yanked',
      keywords: ['yanked'],
      yank: { message: 'Corrupts paths on Windows.', yankedAt: '2026-02-01T00:00:00.000Z' },
    });
    const versions = [buildInfoVersion({ version: '1.2.0', repository: 'https://github.com/acme/file_path' }), yanked];
    expect(drawInfo(versions).plain).toContain(`
Newest      1.2.0
Repository  https://github.com/acme/file_path
Keywords    none
`);
  });

  it('ends the row of a version that is too young with the time it is old enough', () =>
  {
    const drawn = drawInfo([buildInfoVersion({ version: '1.2.3' })], {
      tooYoung: [{
        version: versionSchema.parse('1.2.3'),
        comesOfAgeAt: '2026-01-04T00:00:00.000Z',
        remainingMs: 259_200_000,
      }],
    });

    expect(drawn.plain).toContain(
      '\n1.2.3    published  2026-01-01T00:00:00.000Z  -          accepted        younger than the minimum release age until 2026-01-04T00:00:00.000Z, in 3 days\n',
    );
    expect(drawn.person.replaceAll(/\s+/gu, ' ')).toContain(
      'accepted younger than the minimum release age until 2026-01-04T00:00:00.000Z, in 3 days',
    );
  });

  it('ends the row of a yanked version with the time and the message of its yank', () =>
  {
    const versions = [
      buildInfoVersion({ version: '1.2.0' }),
      buildInfoVersion({
        version: '1.3.0',
        yank: { message: 'Corrupts paths on Windows.', yankedAt: '2026-02-01T00:00:00.000Z' },
      }),
    ];
    const drawn = drawInfo(versions);

    expect(drawn.plain).toContain(`
1.2.0    published  2026-01-01T00:00:00.000Z  -          accepted
1.3.0    published  2026-01-01T00:00:00.000Z  -          accepted        yanked 2026-02-01T00:00:00.000Z: Corrupts paths on Windows.
`);
    expect(drawn.person.replaceAll(/\s+/gu, ' ')).toContain(
      '1.3.0 published 2026-01-01 - accepted yanked 2026-02-01: Corrupts paths on Windows.',
    );
  });

  it('names each distinct deprecation once above the versions, and only its time in their rows', () =>
  {
    const laterDeprecation = { message: 'Old.\nUse 2.', successor: null, deprecatedAt: '2026-12-05T00:00:00.000Z' };
    const versions = [
      buildInfoVersion({ version: '1.0.0', deprecation: specDeprecation }),
      buildInfoVersion({ version: '1.1.0', deprecation: specDeprecation }),
      buildInfoVersion({ version: '1.2.0', deprecation: laterDeprecation }),
      buildInfoVersion({ version: '1.3.0', state: 'unpublished', deprecation: laterDeprecation }),
      buildInfoVersion({ version: '2.0.0' }),
    ];

    expect(drawInfo(versions)).toEqual({
      person: `
  @acme/file_path

  Owner        acme
  Newest       2.0.0
  Repository   none
  Keywords     none

  ▲ Deprecated: 3 of 4 published versions
    2026-12-01, succeeded by @acme/fetch: No longer maintained.
    2026-12-05: Old. Use 2.

  Version   State         Published    Publisher   Platform check
  1.0.0     published     2026-01-01   -           accepted         deprecated 2026-12-01
  1.1.0     published     2026-01-01   -           accepted         deprecated 2026-12-01
  1.2.0     published     2026-01-01   -           accepted         deprecated 2026-12-05
  1.3.0     unpublished   2026-01-01   -           accepted
  2.0.0     published     2026-01-01   -           accepted
`,
      plain: `@acme/file_path
Owner       acme
Newest      2.0.0
Repository  none
Keywords    none
warning  Deprecated: 3 of 4 published versions
  2026-12-01T00:00:00.000Z, succeeded by @acme/fetch: No longer maintained.
  2026-12-05T00:00:00.000Z: Old. Use 2.
Version  State        Published                 Publisher  Platform check
1.0.0    published    2026-01-01T00:00:00.000Z  -          accepted        deprecated 2026-12-01T00:00:00.000Z
1.1.0    published    2026-01-01T00:00:00.000Z  -          accepted        deprecated 2026-12-01T00:00:00.000Z
1.2.0    published    2026-01-01T00:00:00.000Z  -          accepted        deprecated 2026-12-05T00:00:00.000Z
1.3.0    unpublished  2026-01-01T00:00:00.000Z  -          accepted
2.0.0    published    2026-01-01T00:00:00.000Z  -          accepted
`,
    });
  });

  it('says so when every published version is deprecated, and ends a row with the message of its yank', () =>
  {
    const drawn = drawInfo([
      buildInfoVersion({ version: '1.0.0', deprecation: specDeprecation }),
      buildInfoVersion({
        version: '1.1.0',
        deprecation: specDeprecation,
        yank: { message: 'Corrupts paths\non Windows.', yankedAt: '2026-12-02T00:00:00.000Z' },
      }),
      buildInfoVersion({ version: '1.2.0', state: 'unpublished' }),
    ]);

    expect(drawn.plain).toContain('\nwarning  Deprecated: every published version\n');
    expect(drawn.plain).toContain(
      ' deprecated 2026-12-01T00:00:00.000Z, yanked 2026-12-02T00:00:00.000Z: Corrupts paths on Windows.\n',
    );
  });

  it.each<{ state: VersionCheckState; }>([
    { state: 'pending' },
    { state: 'refused' },
    { state: 'undecided' },
    { state: 'uncheckable' },
    { state: 'not-checked' },
  ])('names the state of a version whose check is $state', ({ state }) =>
  {
    const drawn = drawInfo([buildInfoVersion({ version: '1.0.0', platform: state })]);

    expect(drawn.plain).toMatch(new RegExp(`\\n1\\.0\\.0 .* ${state}\\n$`, 'u'));
    expect(drawn.person).toMatch(new RegExp(`\\n {2}1\\.0\\.0 .* ${state}\\n$`, 'u'));
  });

  it('names none for a version without a repository and without keywords', () =>
  {
    expect(drawInfo([buildInfoVersion({ version: '1.0.0' })]).plain).toContain(
      '\nRepository  none\nKeywords    none\n',
    );
  });

  it('names 0 weekly downloads for a package nobody downloaded', () =>
  {
    expect(drawInfo([buildInfoVersion({ version: '1.0.0' })], { weeklyDownloads: 0 }).plain).toContain(
      '\nWeekly downloads  0\n',
    );
  });

  it('shows the GitHub Actions workflow beside each version and the environment where there is one', () =>
  {
    const versions = [
      buildInfoVersion({
        version: '1.0.0',
        trustedPublisher: { repository: 'acme/tools', workflow: 'package.yml', environment: null },
      }),
      buildInfoVersion({
        version: '2.0.0',
        trustedPublisher: { repository: 'acme/files', workflow: 'release.yml', environment: 'production' },
      }),
      buildInfoVersion({ version: '2.0.1', publisher: { githubLogin: 'octo-cat', tokenKind: 'cli' } }),
    ];
    const { person, plain } = drawInfo(versions);

    expect(plain).toMatch(/1\.0\.0 +published .*GitHub Actions +accepted +acme\/tools, package\.yml\n/u);
    expect(plain).toMatch(
      /2\.0\.0 +published .*GitHub Actions +accepted +acme\/files, release\.yml, environment production\n/u,
    );
    expect(plain).toMatch(/2\.0\.1 +published .*octo-cat \(cli token\) +accepted\n/u);
    expect(person.replace(/\s+/gu, ' ')).toContain(
      'GitHub Actions accepted acme/files, release.yml, environment production',
    );
    expect(person).not.toContain('null');
  });

  it('keeps the publisher and the notice of a yank on the same row for an exact version', () =>
  {
    const version = buildInfoVersion({
      version: '1.0.0',
      trustedPublisher: { repository: 'acme/tools', workflow: 'publish.yml', environment: 'release' },
      yank: { yankedAt: '2026-01-03T00:00:00.000Z', message: 'Use 1.0.1.' },
    });
    const { plain } = drawInfo([version], { versionDetail: { version: version.version, latestCheck: null } });

    expect(plain).toContain(
      'acme/tools, publish.yml, environment release, yanked 2026-01-03T00:00:00.000Z: Use 1.0.1.',
    );
  });

  it('names the publisher of a version, and none for a version without one', () =>
  {
    const versions = [
      buildInfoVersion({ version: '1.2.3' }),
      buildInfoVersion({ version: '1.3.0', publisher: { githubLogin: 'octo-cat', tokenKind: 'ci' } }),
    ];

    expect(drawInfo(versions).person).toContain(`
  1.2.3     published   2026-01-01   -                     accepted
  1.3.0     published   2026-01-01   octo-cat (ci token)   accepted
`);
  });

  it('leaves the weekly downloads and the facts of a version out when the registry answered none and no version is published', () =>
  {
    const versions = [buildInfoVersion({ version: '1.0.0', state: 'unpublished', repository: 'https://example.com' })];

    expect(drawInfo(versions).plain).toBe(`@acme/file_path
Owner  acme
Version  State        Published                 Publisher  Platform check
1.0.0    unpublished  2026-01-01T00:00:00.000Z  -          accepted
`);
  });
});
