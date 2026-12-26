import type { PackageListing } from '@rattlebell/contract/routes/packages';

import { describe, expect, it } from 'vitest';

import { toKeyword } from '@rattlebell/contract/keywords';
import { packageListingSchema } from '@rattlebell/contract/routes/packages';

import type { SearchResult } from './search.ts';

import { buildRecordingSpecContext, countTerminalWrites } from '../testing/command-context.ts';
import { searchCommand } from './search.ts';

const fileListing = packageListingSchema.parse({
  name: 'acme__file_path',
  owner: 'acme',
  description: 'Paths of files.',
  latestVersion: '1.2.3',
  latestVersionCheckState: 'accepted',
  updatedAt: '2026-01-01T00:00:00.000Z',
  weeklyDownloads: 42,
});

const fileWatchListing = packageListingSchema.parse({
  name: 'acme__file_watch',
  owner: 'acme',
  description: 'Watches files.',
  latestVersion: null,
  latestVersionCheckState: null,
  updatedAt: '2026-01-02T00:00:00.000Z',
  weeklyDownloads: 0,
});

const buildFoundAnswer = (found: {
  packages?: PackageListing[];
  similarPackages?: PackageListing[];
  nextCursor?: string;
}): Response =>
{
  return Response.json({
    packages: found.packages ?? [],
    similarPackages: found.similarPackages ?? [],
    nextCursor: found.nextCursor ?? null,
  });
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

const buildSearchResult = (result: Partial<SearchResult>): SearchResult =>
{
  return { query: 'file', keyword: null, packages: [], hasMorePackages: false, similarPackages: [], ...result };
};

describe('bell search', () =>
{
  it('answers the closest matches of the words in the order of the registry', async () =>
  {
    const run = await runSearch({
      positionals: ['file', 'watch'],
      answers: [buildFoundAnswer({ packages: [fileWatchListing, fileListing] })],
    });

    expect(run.outcome).toEqual({
      success: true,
      value: buildSearchResult({ query: 'file watch', packages: [fileWatchListing, fileListing] }),
    });
    expect(run.requestedUrls).toEqual(['https://r.test/api/v1/package-search?query=file+watch']);
  });

  it('answers the first page alone and says that more packages match', async () =>
  {
    const run = await runSearch({
      positionals: ['file'],
      answers: [buildFoundAnswer({ packages: [fileListing], nextCursor: '20' })],
    });

    expect(run.outcome).toEqual({
      success: true,
      value: buildSearchResult({ packages: [fileListing], hasMorePackages: true }),
    });
    expect(run.requestedUrls).toHaveLength(1);
  });

  it('answers the packages with similar names', async () =>
  {
    const run = await runSearch({
      positionals: ['flie'],
      answers: [buildFoundAnswer({ similarPackages: [fileListing] })],
    });

    expect(run.outcome).toEqual({
      success: true,
      value: buildSearchResult({ query: 'flie', similarPackages: [fileListing] }),
    });
  });

  it.each([
    [['@Acme/File'], 'acme__file'],
    [['@my-org/x'], 'my_org__x'],
    [['http client'], 'http client'],
    [['  FILE_  ', 'Watch'], 'file_ watch'],
    // The limit of the characters counts the words, not the blanks a reader typed between them.
    [['http', ' '.repeat(110), 'client'], 'http client'],
  ])('asks the registry for %j as "%s"', async (positionals, query) =>
  {
    const run = await runSearch({ positionals: positionals, answers: [buildFoundAnswer({})] });

    expect(run.outcome).toEqual({ success: true, value: buildSearchResult({ query: query }) });
    expect(run.requestedUrls).toEqual([
      `https://r.test/api/v1/package-search?${new URLSearchParams({ query: query }).toString()}`,
    ]);
  });

  it('asks for the normal form of the keyword beside the words, and answers it', async () =>
  {
    const run = await runSearch({
      positionals: ['file'],
      keyword: '  Machine Learning ',
      answers: [buildFoundAnswer({ packages: [fileListing] })],
    });

    expect(run.outcome).toEqual({
      success: true,
      value: buildSearchResult({ keyword: toKeyword('machine-learning'), packages: [fileListing] }),
    });
    expect(run.requestedUrls).toEqual([
      'https://r.test/api/v1/package-search?query=file&keyword=machine-learning',
    ]);
  });

  it.each([
    [[]],
    [['']],
    [[' ', '@']],
  ])('lists every page of the packages for %j, which holds no word', async (positionals) =>
  {
    const run = await runSearch({
      positionals: positionals,
      answers: [
        Response.json({ packages: [fileListing], nextCursor: 'page-2' }),
        Response.json({ packages: [fileWatchListing], nextCursor: null }),
      ],
    });

    expect(run.outcome).toEqual({
      success: true,
      value: buildSearchResult({ query: '', packages: [fileListing, fileWatchListing] }),
    });
    expect(run.requestedUrls).toEqual([
      'https://r.test/api/v1/search?query=',
      'https://r.test/api/v1/search?query=&cursor=page-2',
    ]);
  });

  it('lists the packages of the keyword alone without a word', async () =>
  {
    const run = await runSearch({
      positionals: [],
      keyword: 'C++',
      answers: [Response.json({ packages: [], nextCursor: null })],
    });

    expect(run.outcome).toEqual({ success: true, value: buildSearchResult({ query: '', keyword: toKeyword('c++') }) });
    expect(run.requestedUrls).toEqual(['https://r.test/api/v1/search?query=&keyword=c%2B%2B']);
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

  it.each([
    [['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'], 'a b c d e f g h i'],
    [['k'.repeat(106)], 'k'.repeat(106)],
  ])('refuses %j as invalid-request with the limits, and calls no route', async (positionals, text) =>
  {
    const run = await runSearch({ positionals: positionals, answers: [] });

    expect(run.outcome).toEqual({
      success: false,
      error: {
        code: 'invalid-request',
        message: `The registry cannot search for "${text}", because it holds too many words or characters.`,
        fix:
          'Run `bell search [<word>...] [--keyword <keyword>]` with at most 8 words of at most 105 characters together.',
      },
    });
    expect(run.requestedUrls).toEqual([]);
  });

  it.each([
    [['file']],
    [[]],
  ])('passes on an error of the route for %j', async (positionals) =>
  {
    const error = { code: 'rate-limited', message: 'Too many requests.', fix: 'Wait a minute.' };
    const run = await runSearch({ positionals: positionals, answers: [Response.json(error, { status: 429 })] });

    expect(run.outcome).toEqual({ success: false, error: error });
  });

  it('prints a line for each package, and marks one without a version to add and one the platform check refused', () =>
  {
    const refusedListing = packageListingSchema.parse({ ...fileListing, latestVersionCheckState: 'refused' });
    const result = buildSearchResult({ packages: [fileListing, refusedListing, fileWatchListing] });

    expect(searchCommand.text(result)).toBe(
      [
        '@acme/file_path 1.2.3: Paths of files.',
        '@acme/file_path 1.2.3 (refused by the platform check): Paths of files.',
        '@acme/file_watch (no version to add): Watches files.',
      ].join('\n'),
    );
  });

  it('prints below the matches that more match', () =>
  {
    const result = buildSearchResult({ packages: [fileListing], hasMorePackages: true });

    expect(searchCommand.text(result)).toBe(
      '@acme/file_path 1.2.3: Paths of files.\nMore packages match. Add a word to narrow the search.',
    );
  });

  it('prints the similar names below their heading', () =>
  {
    const result = buildSearchResult({ query: 'flie', similarPackages: [fileListing] });

    expect(searchCommand.text(result)).toBe(
      'No package matches "flie".\nSimilar names:\n  @acme/file_path 1.2.3: Paths of files.',
    );
  });

  it.each([
    [{ query: 'file', keyword: null }, 'No package matches "file".'],
    [{ query: '', keyword: toKeyword('http') }, 'No package has the keyword "http".'],
    [{ query: 'file', keyword: toKeyword('http') }, 'No package with the keyword "http" matches "file".'],
  ])('names what it searched when nothing matched: %o', (search, text) =>
  {
    expect(searchCommand.text(buildSearchResult(search))).toBe(text);
  });

  it('writes nothing to the terminal', async () =>
  {
    const writes = await countTerminalWrites(() =>
    {
      return runSearch({ positionals: ['file'], answers: [buildFoundAnswer({ packages: [fileListing] })] });
    });

    expect(writes).toBe(0);
  });
});
