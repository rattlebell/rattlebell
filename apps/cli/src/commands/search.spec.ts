import { describe, expect, it } from 'vitest';

import { toKeyword } from '@rattlebell/contract/keywords';

import { buildRecordingSpecContext, countTerminalWrites } from '../testing/command-context.ts';
import { searchCommand } from './search.ts';

const fileSummary = {
  name: 'acme__file_path',
  owner: 'acme',
  description: 'Paths of files.',
  latestVersion: '1.2.3',
  latestVersionPlatformCheckState: 'accepted',
  updatedAt: '2026-01-01T00:00:00.000Z',
  weeklyDownloads: 42,
};

const fileWatchSummary = {
  name: 'acme__file_watch',
  owner: 'acme',
  description: 'Watches files.',
  latestVersion: null,
  latestVersionPlatformCheckState: null,
  updatedAt: '2026-01-02T00:00:00.000Z',
  weeklyDownloads: 0,
};

const emptyPage = (): Response =>
{
  return Response.json({ packages: [], nextCursor: null });
};

const runSearch = async (params: {
  positionals: string[];
  keyword?: string;
  answers: Response[];
}): Promise<{
  outcome: Awaited<ReturnType<typeof searchCommand.run>>;
  requestedUrls: string[];
}> =>
{
  const spec = buildRecordingSpecContext({ cwd: '/project', answers: params.answers });
  const input = { options: { keyword: params.keyword ?? null }, positionals: params.positionals };
  const outcome = await searchCommand.run(input, spec.context);

  return { outcome: outcome, requestedUrls: spec.requestedUrls };
};

const buildSearchResultText = (params: { query: string; keyword: string | null; }): string =>
{
  const keyword = params.keyword === null ? null : toKeyword(params.keyword);

  return searchCommand.text({ query: params.query, keyword: keyword, packages: [] });
};

describe('bell search', () =>
{
  it('answers the packages of the route for the query', async () =>
  {
    const run = await runSearch({
      positionals: ['file_'],
      answers: [Response.json({ packages: [fileSummary], nextCursor: null })],
    });

    expect(run.outcome).toEqual({ success: true, value: { query: 'file_', keyword: null, packages: [fileSummary] } });
    expect(run.requestedUrls).toEqual(['https://r.test/api/v1/packages?query=file_']);
  });

  it('answers an empty list', async () =>
  {
    const run = await runSearch({ positionals: ['zzz'], answers: [emptyPage()] });

    expect(run.outcome).toEqual({ success: true, value: { query: 'zzz', keyword: null, packages: [] } });
  });

  it('reads every page through the cursor', async () =>
  {
    const run = await runSearch({
      positionals: ['acme__file'],
      answers: [
        Response.json({ packages: [fileSummary], nextCursor: 'page-2' }),
        Response.json({ packages: [fileWatchSummary], nextCursor: null }),
      ],
    });

    expect(run.outcome).toEqual({
      success: true,
      value: { query: 'acme__file', keyword: null, packages: [fileSummary, fileWatchSummary] },
    });
    expect(run.requestedUrls).toEqual([
      'https://r.test/api/v1/packages?query=acme__file',
      'https://r.test/api/v1/packages?query=acme__file&cursor=page-2',
    ]);
  });

  it.each([
    ['@acme/file', 'acme__file'],
    ['@Acme/File', 'acme__file'],
    ['@my-org/x', 'my_org__x'],
    ['FILE_', 'file_'],
  ])('asks the registry for %s as %s', async (query, prefix) =>
  {
    const run = await runSearch({ positionals: [query], answers: [emptyPage()] });

    expect(run.outcome).toEqual({ success: true, value: { query: prefix, keyword: null, packages: [] } });
    expect(run.requestedUrls).toEqual([`https://r.test/api/v1/packages?query=${prefix}`]);
  });

  it('lists every package without a query', async () =>
  {
    const run = await runSearch({
      positionals: [],
      answers: [Response.json({ packages: [fileSummary], nextCursor: null })],
    });

    expect(run.outcome).toEqual({ success: true, value: { query: '', keyword: null, packages: [fileSummary] } });
    expect(run.requestedUrls).toEqual(['https://r.test/api/v1/packages?query=']);
  });

  it('labels a package whose versions are all yanked or unpublished as having no version to add', async () =>
  {
    const run = await runSearch({
      positionals: ['acme__file_watch'],
      answers: [Response.json({ packages: [fileWatchSummary], nextCursor: null })],
    });

    expect(run.outcome.success ? searchCommand.text(run.outcome.value) : null).toBe(
      '@acme/file_watch (no version to add): Watches files.',
    );
  });

  it('asks every page for the normal form of the keyword beside the query, and answers it', async () =>
  {
    const run = await runSearch({
      positionals: ['acme__file'],
      keyword: '  Machine Learning ',
      answers: [
        Response.json({ packages: [fileSummary], nextCursor: 'page-2' }),
        Response.json({ packages: [fileWatchSummary], nextCursor: null }),
      ],
    });

    expect(run.outcome).toEqual({
      success: true,
      value: { query: 'acme__file', keyword: 'machine-learning', packages: [fileSummary, fileWatchSummary] },
    });
    expect(run.requestedUrls).toEqual([
      'https://r.test/api/v1/packages?query=acme__file&keyword=machine-learning',
      'https://r.test/api/v1/packages?query=acme__file&keyword=machine-learning&cursor=page-2',
    ]);
  });

  it('searches by the keyword alone without a query', async () =>
  {
    const run = await runSearch({ positionals: [], keyword: 'C++', answers: [emptyPage()] });

    expect(run.outcome).toEqual({ success: true, value: { query: '', keyword: 'c++', packages: [] } });
    expect(run.requestedUrls).toEqual(['https://r.test/api/v1/packages?query=&keyword=c%2B%2B']);
  });

  it.each([
    [''],
    ['-http'],
    ['http/2'],
    ['k'.repeat(51)],
  ])('refuses the keyword "%s" as invalid-request with the rule, and calls no route', async (keyword) =>
  {
    const run = await runSearch({ positionals: ['file'], keyword: keyword, answers: [] });

    const error = run.outcome.success ? null : run.outcome.error;

    expect(error?.code).toBe('invalid-request');
    expect(error?.message).toContain(`"${keyword}"`);
    expect(error?.fix).toContain('up to 50 letters, digits, and - _ . + #, starting with a letter or a digit');
    expect(run.requestedUrls).toEqual([]);
  });

  it('passes on an error of the route', async () =>
  {
    const error = { code: 'rate-limited', message: 'Too many requests.', fix: 'Wait a minute.' };
    const run = await runSearch({ positionals: ['file'], answers: [Response.json(error, { status: 429 })] });

    expect(run.outcome).toEqual({ success: false, error: error });
  });

  it('refuses more than one query as invalid-request with the usage, and calls no route', async () =>
  {
    const run = await runSearch({ positionals: ['a', 'b'], answers: [] });

    const error = run.outcome.success ? null : run.outcome.error;

    expect(error?.code).toBe('invalid-request');
    expect(error?.message).toContain('a b');
    expect(error?.fix).toContain('bell search [<query>] [--keyword <keyword>]');
    expect(run.requestedUrls).toEqual([]);
  });

  it.each([
    [{ query: 'file', keyword: null }, 'No package name starts with "file".'],
    [{ query: '', keyword: 'http' }, 'No package has the keyword "http".'],
    [{ query: 'file', keyword: 'http' }, 'No package with the keyword "http" has a name that starts with "file".'],
  ])('names what it searched when nothing matched: %o', (search, text) =>
  {
    expect(buildSearchResultText(search)).toBe(text);
  });

  it('writes nothing to the terminal', async () =>
  {
    const writes = await countTerminalWrites(() =>
    {
      return runSearch({
        positionals: ['file'],
        answers: [Response.json({ packages: [fileSummary], nextCursor: null })],
      });
    });

    expect(writes).toBe(0);
  });
});
