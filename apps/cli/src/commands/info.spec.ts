import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { VersionCheckState } from '@rattlebell/contract/checks';
import type { PackageDocument, PackageVersion } from '@rattlebell/contract/package-document';
import type { SpecPackageVersionParams } from '@rattlebell/contract/package-document.fixtures';

import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  buildSpecVersionAdvisory,
  specDeprecation,
} from '@rattlebell/contract/package-document.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';

import type { InfoResult } from './info.ts';

import { buildRecordingSpecContext, countTerminalWrites, listSpecNoticeTexts } from '../testing/command-context.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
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

const runInfo = async (positionals: string[], answers: Response[], cwd = '/project'): Promise<{
  outcome: Awaited<ReturnType<typeof infoCommand.run>>;
  requestedUrls: string[];
  noticeTexts: string[];
}> =>
{
  const spec = buildRecordingSpecContext({ cwd: cwd, answers: answers });
  const outcome = await infoCommand.run({ options: {}, positionals: positionals }, spec.context);

  return {
    outcome: outcome,
    requestedUrls: spec.requestedUrls,
    noticeTexts: listSpecNoticeTexts(spec.reportedEvents),
  };
};

describe('bell info', () =>
{
  it.each(['@acme/file_path', 'acme__file_path', '@Acme/File_Path'])(
    'asks the registry for %s as acme__file_path and answers its document with its weekly downloads',
    async (name) =>
    {
      const run = await runInfo([name], [Response.json(document), Response.json(downloads)]);

      expect(run.outcome).toEqual({
        success: true,
        value: { document: document, servesAdvisories: true, weeklyDownloads: 1234, tooYoung: [youngVersion] },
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
      value: { document: document, servesAdvisories: true, weeklyDownloads: null, tooYoung: [youngVersion] },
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

  it('passes on not-found of the document, whatever the downloads answer', async () =>
  {
    const error = { code: 'not-found', message: 'No package acme__file_path.', fix: 'Check the name.' };
    const run = await runInfo(['@acme/file_path'], [Response.json(error, { status: 404 }), Response.json(downloads)]);

    expect(run.outcome).toEqual({ success: false, error: error });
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

const drawInfo = (
  versions: PackageVersion[],
  result: Partial<Pick<InfoResult, 'weeklyDownloads' | 'tooYoung'>> = {},
): ReturnType<typeof drawSpecResult> =>
{
  return drawSpecResult(infoCommand, {
    document: {
      ...buildInfoDocument(versions),
      versions: versions.map((version) => ({ ...version, advisories: version.advisories ?? [] })),
    },
    servesAdvisories: true,
    weeklyDownloads: null,
    tooYoung: [],
    ...result,
  });
};

describe('what bell info shows', () =>
{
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
