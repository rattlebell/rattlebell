import { describe, expect, it } from 'vitest';

import type { VersionCheckState } from '@rattlebell/contract/checks';
import type { PackageDocument, PackageVersion } from '@rattlebell/contract/package-document';

import type { SpecPlatform } from '../testing/package-documents.ts';

import { buildRecordingSpecContext, countTerminalWrites } from '../testing/command-context.ts';
import { buildSpecPackageDocumentFromVersions, buildSpecPackageVersion } from '../testing/package-documents.ts';
import { infoCommand } from './info.ts';

const INTEGRITY = `sha256-${'A'.repeat(43)}=`;

const buildInfoVersion = (params: {
  version: string;
  state?: PackageVersion['state'];
  repository?: string | null;
  keywords?: string[];
  yank?: PackageVersion['yank'];
  publisher?: PackageVersion['publisher'];
  platform?: SpecPlatform;
}): PackageVersion =>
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

const runInfo = async (positionals: string[], answers: Response[]): Promise<{
  outcome: Awaited<ReturnType<typeof infoCommand.run>>;
  requestedUrls: string[];
}> =>
{
  const spec = buildRecordingSpecContext({ cwd: '/project', answers: answers });
  const outcome = await infoCommand.run({ options: {}, positionals: positionals }, spec.context);

  return { outcome: outcome, requestedUrls: spec.requestedUrls };
};

describe('bell info', () =>
{
  it.each(['@acme/file_path', 'acme__file_path', '@Acme/File_Path'])(
    'asks the registry for %s as acme__file_path and answers its document with its weekly downloads',
    async (name) =>
    {
      const run = await runInfo([name], [Response.json(document), Response.json(downloads)]);

      expect(run.outcome).toEqual({ success: true, value: { document: document, weeklyDownloads: 1234 } });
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

    expect(run.outcome).toEqual({ success: true, value: { document: document, weeklyDownloads: null } });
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

describe('the text of bell info', () =>
{
  it('names the weekly downloads, then the repository and the keywords of the newest published version, before every version', () =>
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

    expect(infoCommand.text({ document: buildInfoDocument(versions), weeklyDownloads: 1234567 })).toBe(
      [
        '@acme/file_path, owned by acme',
        'Weekly downloads: 1,234,567',
        'Repository: https://github.com/acme/file_path',
        'Keywords: path, file',
        'Versions:',
        '  1.0.0 published 2026-01-01T00:00:00.000Z, platform check: accepted',
        '  1.2.0 published 2026-01-01T00:00:00.000Z, platform check: accepted',
        '  1.3.0 unpublished 2026-01-01T00:00:00.000Z, platform check: accepted',
      ].join('\n'),
    );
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
    const text = infoCommand.text({ document: buildInfoDocument(versions), weeklyDownloads: null });

    expect(text).toContain('\nRepository: https://github.com/acme/file_path\nKeywords: none\n');
  });

  it('ends the line of a yanked version with the time and the message of its yank', () =>
  {
    const versions = [
      buildInfoVersion({ version: '1.2.0' }),
      buildInfoVersion({
        version: '1.3.0',
        yank: { message: 'Corrupts paths on Windows.', yankedAt: '2026-02-01T00:00:00.000Z' },
      }),
    ];
    const text = infoCommand.text({ document: buildInfoDocument(versions), weeklyDownloads: null });

    expect(text).toContain(
      [
        'Versions:',
        '  1.2.0 published 2026-01-01T00:00:00.000Z, platform check: accepted',
        '  1.3.0 published 2026-01-01T00:00:00.000Z, platform check: accepted, yanked 2026-02-01T00:00:00.000Z: Corrupts paths on Windows.',
      ].join('\n'),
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
    const text = infoCommand.text({
      document: buildInfoDocument([buildInfoVersion({ version: '1.0.0', platform: state })]),
      weeklyDownloads: null,
    });

    expect(text.split('\n').at(-1)).toBe(`  1.0.0 published 2026-01-01T00:00:00.000Z, platform check: ${state}`);
  });

  it('names none for a version without a repository and without keywords', () =>
  {
    const text = infoCommand.text({
      document: buildInfoDocument([buildInfoVersion({ version: '1.0.0' })]),
      weeklyDownloads: null,
    });

    expect(text).toContain('\nRepository: none\nKeywords: none\n');
  });

  it('names 0 weekly downloads for a package nobody downloaded', () =>
  {
    const text = infoCommand.text({
      document: buildInfoDocument([buildInfoVersion({ version: '1.0.0' })]),
      weeklyDownloads: 0,
    });

    expect(text).toContain('\nWeekly downloads: 0\n');
  });

  it('ends the line of a version with its publisher, and keeps the line of a version without one', () =>
  {
    const versions = [
      buildInfoVersion({ version: '1.2.3' }),
      buildInfoVersion({ version: '1.3.0', publisher: { githubLogin: 'octo-cat', tokenKind: 'ci' } }),
    ];
    const text = infoCommand.text({ document: buildInfoDocument(versions), weeklyDownloads: null });

    expect(text.split('\n').slice(-2)).toEqual([
      '  1.2.3 published 2026-01-01T00:00:00.000Z, platform check: accepted',
      '  1.3.0 published 2026-01-01T00:00:00.000Z by octo-cat with a ci token, platform check: accepted',
    ]);
  });

  it('names the publisher of a yanked version before its yank', () =>
  {
    const yanked = buildInfoVersion({
      version: '1.3.0',
      publisher: { githubLogin: 'octo-cat', tokenKind: 'cli' },
      yank: { message: 'Corrupts paths on Windows.', yankedAt: '2026-02-01T00:00:00.000Z' },
    });
    const text = infoCommand.text({ document: buildInfoDocument([yanked]), weeklyDownloads: null });

    expect(text.split('\n').at(-1)).toBe(
      '  1.3.0 published 2026-01-01T00:00:00.000Z by octo-cat with a cli token, platform check: accepted, yanked 2026-02-01T00:00:00.000Z: Corrupts paths on Windows.',
    );
  });

  it('leaves the weekly downloads and both version lines out when the registry answered none and no version is published', () =>
  {
    const versions = [buildInfoVersion({ version: '1.0.0', state: 'unpublished', repository: 'https://example.com' })];
    const text = infoCommand.text({ document: buildInfoDocument(versions), weeklyDownloads: null });

    expect(text).toBe(
      [
        '@acme/file_path, owned by acme',
        'Versions:',
        '  1.0.0 unpublished 2026-01-01T00:00:00.000Z, platform check: accepted',
      ].join('\n'),
    );
  });
});
