import type { PackageSort } from '@rattlebell/contract/package-search';
import type { MemberPackageListing } from '@rattlebell/contract/routes/members';
import type { PackageListing } from '@rattlebell/contract/routes/packages';
import type { PackageSearchResult } from '@rattlebell/contract/routes/search';

import { beforeEach, describe, expect, it } from 'vitest';

import { buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { toKeyword } from '@rattlebell/contract/keywords';
import { membersRoutes } from '@rattlebell/contract/routes/members';
import { packageListingSchema } from '@rattlebell/contract/routes/packages';

import type { SearchResult } from './search.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  buildFakeRegistrySpecContext,
  buildRecordingSpecContext,
  countTerminalWrites,
} from '../testing/command-context.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { searchCommand } from './search.ts';

// A listing as bell search prints it.
const searchListingSchema = packageListingSchema.omit({ totalWeeklyDownloads: true }).transform((listing) =>
{
  return { ...listing, bellCount: listing.starCount };
});

const fileListing = searchListingSchema.parse({
  name: 'acme__file_path',
  owner: 'acme',
  description: 'Paths of files.',
  latestVersion: '1.2.3',
  latestVersionCheckState: 'accepted',
  updatedAt: '2026-01-01T00:00:00.000Z',
  weeklyDownloads: 42,
});

const fileWatchListing = searchListingSchema.parse({
  name: 'acme__file_watch',
  owner: 'acme',
  description: 'Watches files.',
  latestVersion: null,
  latestVersionCheckState: null,
  updatedAt: '2026-01-02T00:00:00.000Z',
  weeklyDownloads: 0,
});

const refusedListing = searchListingSchema.parse({ ...fileListing, latestVersionCheckState: 'refused' });

// The registry also sends the downloads with those of CI, which no result of the command holds.
const toRegistryListing = (listing: typeof fileListing): PackageListing =>
{
  return { ...listing, totalWeeklyDownloads: 512 };
};

const buildFoundAnswer = (
  result: Partial<Pick<SearchResult, 'packages' | 'similarPackages'> & Pick<PackageSearchResult, 'nextCursor'>>,
): Response =>
{
  const answer: PackageSearchResult = {
    packages: (result.packages ?? []).map(toRegistryListing),
    similarPackages: (result.similarPackages ?? []).map(toRegistryListing),
    nextCursor: result.nextCursor ?? null,
  };

  return Response.json(answer);
};

const runSearch = async (params: {
  positionals: string[];
  keyword?: string;
  sort?: string;
  all?: boolean;
  answers: Response[];
}): Promise<{
  outcome: Awaited<ReturnType<typeof searchCommand.run>>;
  requestedUrls: string[];
}> =>
{
  const spec = buildRecordingSpecContext({ cwd: '/project', answers: params.answers });
  const input = {
    options: { keyword: params.keyword ?? null, sort: params.sort ?? null, all: params.all ?? false },
    positionals: params.positionals,
  };
  const outcome = await searchCommand.run(input, spec.context);

  return { outcome: outcome, requestedUrls: spec.requestedUrls };
};

const buildSearchResult = (result: Partial<SearchResult>): SearchResult =>
{
  return {
    query: 'file',
    keyword: null,
    privatePackages: [],
    packages: [],
    hasMorePackages: false,
    similarPackages: [],
    ...result,
  };
};

const READ_TOKEN = 'bell_read_spec';

const MEMBER_SCOPES_PATH = '/api/v1/members/scopes';
const MEMBER_PACKAGES_PATH = '/api/v1/members/packages';
const PACKAGE_SEARCH_PATH = '/api/v1/package-search';
const PACKAGE_LIST_PATH = '/api/v1/search';
const RANKINGS_PATH = '/api/v1/package-rankings';

const emptyPage = buildJsonAnswer(200, { packages: [], similarPackages: [], nextCursor: null });

const buildPrivateListing = (
  fields: { name: string; description: string; keywords?: string[]; },
): MemberPackageListing =>
{
  return membersRoutes.listMemberPackages.response.shape.packages.element.parse({
    owner: 'acme',
    latestVersion: '1.0.0',
    latestVersionCheckState: 'accepted',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...fields,
  });
};

const ledgerListing = buildPrivateListing({
  name: 'acme__ledger',
  description: 'Books of the team.',
  keywords: ['money'],
});
const payrollListing = buildPrivateListing({ name: 'acme__payroll', description: 'Pays the team.' });

const listRequestedPaths = (): string[] =>
{
  return fakeRegistry.requests.map((request) => request.path).toSorted();
};

// The scope acme with two private packages on two pages, beside a registry without a public match.
const serveMemberRoutes = (): void =>
{
  fakeRegistry.answerRoute(`GET ${MEMBER_SCOPES_PATH}`, [buildJsonAnswer(200, { scopes: [{ scope: 'acme' }] })]);
  fakeRegistry.answerRoute(`GET ${MEMBER_PACKAGES_PATH}`, [
    buildJsonAnswer(200, { packages: [ledgerListing], nextCursor: 'page-2' }),
    buildJsonAnswer(200, { packages: [payrollListing], nextCursor: null }),
  ]);

  for (const path of [PACKAGE_SEARCH_PATH, PACKAGE_LIST_PATH, RANKINGS_PATH])
  {
    fakeRegistry.answerRoute(`GET ${path}`, [emptyPage]);
  }
};

const runMemberSearch = (params: {
  positionals?: string[];
  keyword?: string;
  sort?: string;
  all?: boolean;
  env?: Record<string, string>;
}): ReturnType<typeof searchCommand.run> =>
{
  const { context } = buildFakeRegistrySpecContext({ env: params.env ?? { RATTLEBELL_READ_TOKEN: READ_TOKEN } });

  return searchCommand.run({
    options: { keyword: params.keyword ?? null, sort: params.sort ?? null, all: params.all ?? false },
    positionals: params.positionals ?? [],
  }, context);
};

describe('the private packages of bell search', () =>
{
  beforeEach(() =>
  {
    fakeRegistry.reset();
    serveMemberRoutes();
  });

  it.each([
    { title: 'a word', input: { positionals: ['team'] }, found: [ledgerListing, payrollListing] },
    { title: 'the start of a name', input: { positionals: ['pay'] }, found: [payrollListing] },
    { title: 'a word none matches', input: { positionals: ['http'] }, found: [] },
    { title: 'a word with --all', input: { positionals: ['team'], all: true }, found: [ledgerListing, payrollListing] },
    { title: 'a word and a keyword', input: { positionals: ['team'], keyword: 'Money' }, found: [ledgerListing] },
    { title: 'a keyword alone', input: { keyword: 'money' }, found: [ledgerListing] },
    // As the public search, which takes the keyword whole.
    { title: 'the start of a keyword', input: { keyword: 'mon' }, found: [] },
    { title: 'neither', input: {}, found: [ledgerListing, payrollListing] },
  ])('come from every page, matched by $title', async ({ input, found }) =>
  {
    const result = getSpecValue(await runMemberSearch(input));

    expect(result.privatePackages).toEqual(found);
    expect(result.packages).toEqual([]);
    expect(listRequestedPaths()).toEqual([
      MEMBER_PACKAGES_PATH,
      MEMBER_PACKAGES_PATH,
      MEMBER_SCOPES_PATH,
      'positionals' in input ? PACKAGE_SEARCH_PATH : PACKAGE_LIST_PATH,
    ].toSorted());
  });

  it('are left out of a ranking, with no request to a member route', async () =>
  {
    expect(getSpecValue(await runMemberSearch({ sort: 'stars' })).privatePackages).toEqual([]);
    expect(listRequestedPaths()).toEqual([RANKINGS_PATH]);
  });

  it('cost a run without a login no request', async () =>
  {
    expect(getSpecValue(await runMemberSearch({ positionals: ['team'], env: {} })).privatePackages).toEqual([]);
    expect(fakeRegistry.requests).toEqual([{ method: 'GET', path: PACKAGE_SEARCH_PATH, authorization: null }]);
  });

  it('are not asked for where the run reads no scope', async () =>
  {
    fakeRegistry.answerRoute(`GET ${MEMBER_SCOPES_PATH}`, [buildJsonAnswer(200, { scopes: [] })]);

    expect(getSpecValue(await runMemberSearch({ positionals: ['team'] })).privatePackages).toEqual([]);
    expect(listRequestedPaths()).toEqual([MEMBER_SCOPES_PATH, PACKAGE_SEARCH_PATH]);
  });

  it.each([MEMBER_SCOPES_PATH, MEMBER_PACKAGES_PATH])('fail the command with the error of %s', async (path) =>
  {
    const error = { code: 'internal', message: 'The registry failed.', fix: 'Run the command again later.' };

    fakeRegistry.answerRoute(`GET ${path}`, [buildJsonAnswer(500, error)]);

    expect(getSpecError(await runMemberSearch({ positionals: ['team'] }))).toEqual(error);
  });

  it('stand in a section before the public matches', () =>
  {
    const result = buildSearchResult({ privatePackages: [ledgerListing], packages: [fileListing] });

    expect(drawSpecResult(searchCommand, result)).toEqual({
      person: `
  Private packages
    @acme/ledger   1.0.0   Books of the team.

  @acme/file_path   1.2.3   Paths of files.
`,
      plain: `Private packages:
  @acme/ledger  1.0.0  Books of the team.

@acme/file_path  1.2.3  Paths of files.
`,
    });
  });

  it.each([
    { query: '', keyword: null, text: 'The registry has no public packages' },
    { query: 'team', keyword: null, text: 'No public package matches "team"' },
    { query: '', keyword: toKeyword('money'), text: 'No public package has the keyword "money"' },
    { query: 'team', keyword: toKeyword('money'), text: 'No public package with the keyword "money" matches "team"' },
  ])('leave "$text" to say of the public ones', ({ query, keyword, text }) =>
  {
    const result = buildSearchResult({ query: query, keyword: keyword, privatePackages: [ledgerListing] });

    expect(drawSpecResult(searchCommand, result).plain).toContain(`\n${text}\n`);
  });
});

describe('bell search', () =>
{
  const firstPublishedAt = '2025-03-09T15:40:00.000Z';
  const ranked = {
    ...fileListing,
    firstPublishedAt: firstPublishedAt,
    score: 88,
    scoreTenths: 882,
    bellCount: 6,
    starCount: 6,
  };

  it.each([
    { sort: 'newest', ranking: 'newest', column: 'First published', figure: '2025-03-09' },
    { sort: 'weekly-downloads', ranking: 'weekly-downloads', column: 'Downloads (7d)', figure: '42' },
    { sort: 'bells', ranking: 'stars', column: 'Bells', figure: '6' },
    // The older name of bells, which scripts pass.
    { sort: 'stars', ranking: 'stars', column: 'Bells', figure: '6' },
    { sort: 'score', ranking: 'score', column: 'Score', figure: '88.2' },
  ])('shows the first page by $sort with its deciding column in either form', async (example) =>
  {
    const { sort, ranking, column, figure } = example;
    const { outcome, requestedUrls } = await runSearch({
      positionals: [],
      sort: sort,
      answers: [Response.json({ packages: [toRegistryListing(ranked)], nextCursor: '50' })],
    });

    expect(requestedUrls).toEqual([`https://r.test/api/v1/package-rankings?ranking=${ranking}`]);
    expect(outcome).toEqual({
      success: true,
      value: {
        query: '',
        keyword: null,
        ranking: sort,
        privatePackages: [],
        packages: [ranked],
        hasMorePackages: true,
        similarPackages: [],
      },
    });
    if (!outcome.success)
    {
      throw new Error(outcome.error.message);
    }

    const output = drawSpecResult(searchCommand, outcome.value);
    for (const text of [output.plain, output.person])
    {
      expect(text).toContain(column);
      expect(text).toContain(figure);
      expect(text).toContain('--all');
      expect(text).not.toContain('another word');
    }
  });

  it.each<{ ranking: PackageSort; column: string; }>([
    { ranking: 'score', column: 'Score' },
    { ranking: 'bells', column: 'Bells' },
    { ranking: 'stars', column: 'Bells' },
  ])('keeps the column $column of the ranking $ranking when no package has the figure', ({ ranking, column }) =>
  {
    const result = buildSearchResult({
      query: '',
      ranking: ranking,
      packages: [{ ...fileListing, firstPublishedAt: firstPublishedAt }],
    });
    const output = drawSpecResult(searchCommand, result);

    for (const text of [output.plain, output.person])
    {
      expect(text).toContain(column);
      expect(text).toMatch(/1\.2\.3 +- +Paths/u);
    }
  });

  it('carries the keyword and ranking to the next page in registry order with --all', async () =>
  {
    const first = { ...fileWatchListing, firstPublishedAt: '2025-09-10T00:00:00.000Z' };
    const { outcome, requestedUrls } = await runSearch({
      positionals: [],
      sort: 'newest',
      keyword: 'Machine Learning',
      all: true,
      answers: [
        Response.json({ packages: [first], nextCursor: '50' }),
        Response.json({ packages: [ranked], nextCursor: null }),
      ],
    });
    const url = 'https://r.test/api/v1/package-rankings?ranking=newest&keyword=machine-learning';
    expect(requestedUrls).toEqual([url, `${url}&cursor=50`]);
    expect(outcome).toEqual({
      success: true,
      value: {
        query: '',
        keyword: 'machine-learning',
        ranking: 'newest',
        privatePackages: [],
        packages: [first, ranked],
        hasMorePackages: false,
        similarPackages: [],
      },
    });
  });

  it.each([
    { sort: 'name', positionals: [], fix: 'Write one of bells, score, newest, or weekly-downloads after --sort.' },
    {
      sort: 'bells',
      positionals: ['file'],
      fix: 'Leave out --sort to search by word, or use --keyword to limit a ranking to one keyword.',
    },
  ])('refuses an unavailable order before a request ($sort, $positionals)', async ({ sort, positionals, fix }) =>
  {
    const run = await runSearch({ sort: sort, positionals: positionals, answers: [] });

    expect(run.outcome).toMatchObject({ success: false, error: { code: 'invalid-request', fix: fix } });
    expect(run.requestedUrls).toEqual([]);
  });

  it.each(['50', '20', '10001', 'bad'])('stops at a ranking cursor that cannot advance (%s)', async (cursor) =>
  {
    const run = await runSearch({
      positionals: [],
      sort: 'score',
      all: true,
      answers: [
        Response.json({ packages: [ranked], nextCursor: '50' }),
        Response.json({ packages: [ranked], nextCursor: cursor }),
      ],
    });

    expect(run.outcome).toMatchObject({ success: false, error: { code: 'internal' } });
    expect(run.requestedUrls).toHaveLength(2);
  });

  it.each<{
    title: string;
    positionals: string[];
    keyword?: string;
    answers: Response[];
    result: Partial<SearchResult>;
    requestedUrls: string[];
  }>([
    {
      title: 'answers the closest matches of the words in the order of the registry',
      positionals: ['file', 'watch'],
      answers: [buildFoundAnswer({ packages: [fileWatchListing, fileListing] })],
      result: { query: 'file watch', packages: [fileWatchListing, fileListing] },
      requestedUrls: ['https://r.test/api/v1/package-search?query=file+watch'],
    },
    {
      title: 'answers the first page alone and says that more packages match',
      positionals: ['file'],
      answers: [buildFoundAnswer({ packages: [fileListing], nextCursor: '20' })],
      result: { packages: [fileListing], hasMorePackages: true },
      requestedUrls: ['https://r.test/api/v1/package-search?query=file'],
    },
    {
      title: 'answers the packages with similar names',
      positionals: ['flie'],
      answers: [buildFoundAnswer({ similarPackages: [fileListing] })],
      result: { query: 'flie', similarPackages: [fileListing] },
      requestedUrls: ['https://r.test/api/v1/package-search?query=flie'],
    },
    {
      title: 'asks for the normal form of the keyword beside the words, and answers it',
      positionals: ['file'],
      keyword: '  Machine Learning ',
      answers: [buildFoundAnswer({ packages: [fileListing] })],
      result: { keyword: toKeyword('machine-learning'), packages: [fileListing] },
      requestedUrls: ['https://r.test/api/v1/package-search?query=file&keyword=machine-learning'],
    },
    {
      title: 'lists the packages of the keyword alone without a word',
      positionals: [],
      keyword: 'C++',
      answers: [Response.json({ packages: [], nextCursor: null })],
      result: { query: '', keyword: toKeyword('c++') },
      requestedUrls: ['https://r.test/api/v1/search?query=&keyword=c%2B%2B'],
    },
  ])('$title', async (example) =>
  {
    const run = await runSearch(example);

    expect(run.outcome).toEqual({ success: true, value: buildSearchResult(example.result) });
    expect(run.requestedUrls).toEqual(example.requestedUrls);
  });

  it('follows every word search page with --all and keeps the keyword, order and first suggestions', async () =>
  {
    const run = await runSearch({
      positionals: ['File', 'Path'],
      keyword: 'Machine Learning',
      all: true,
      answers: [
        buildFoundAnswer({ packages: [fileListing], similarPackages: [refusedListing], nextCursor: '20' }),
        buildFoundAnswer({ packages: [fileWatchListing], nextCursor: '40' }),
        buildFoundAnswer({ packages: [] }),
      ],
    });

    expect(run.outcome).toEqual({
      success: true,
      value: buildSearchResult({
        query: 'file path',
        keyword: toKeyword('machine-learning'),
        packages: [fileListing, fileWatchListing],
        similarPackages: [refusedListing],
      }),
    });
    const url = 'https://r.test/api/v1/package-search?query=file+path&keyword=machine-learning';

    expect(run.requestedUrls).toEqual([url, `${url}&cursor=20`, `${url}&cursor=40`]);
  });

  it('keeps a search with no words in name order with --all too', async () =>
  {
    const run = await runSearch({
      positionals: [],
      all: true,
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

  it.each([
    { input: { positionals: ['file'] }, first: buildFoundAnswer({ packages: [fileListing], nextCursor: '20' }) },
    { input: { positionals: [], sort: 'bells' }, first: Response.json({ packages: [ranked], nextCursor: '50' }) },
  ])(
    'passes on the error of a later page without a partial result ($input)',
    async ({ input, first }) =>
    {
      const error = { code: 'rate-limited', message: 'Too many requests.', fix: 'Wait a minute.' };
      const run = await runSearch({
        ...input,
        all: true,
        answers: [
          first,
          Response.json(error, { status: 429 }),
        ],
      });

      expect(run.outcome).toEqual({ success: false, error: error });
      expect(run.requestedUrls).toHaveLength(2);
    },
  );

  it.each(['20', '10', 'page-3', '201'])('stops at a search cursor "%s" that cannot lead on from 20', async (cursor) =>
  {
    const run = await runSearch({
      positionals: ['file'],
      all: true,
      answers: [buildFoundAnswer({ nextCursor: '20' }), buildFoundAnswer({ nextCursor: cursor })],
    });

    expect(run.outcome).toMatchObject({ success: false, error: { code: 'internal' } });
    expect(run.requestedUrls).toHaveLength(2);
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
          'Run `bell search [<word>...] [--keyword <keyword>] [--sort <ranking>] [--all]` with at most 8 words of at most 105 characters together.',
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

  it.each<{
    title: string;
    result: Partial<SearchResult>;
    person: string;
    plain: string;
  }>([
    {
      title: 'lists the packages in columns, marking one without a version to add and one refused',
      result: { packages: [fileListing, refusedListing, fileWatchListing] },
      person: `
  @acme/file_path    1.2.3                                    Paths of files.
  @acme/file_path    1.2.3 (the platform refused its proof)   Paths of files.
  @acme/file_watch   no version to add                        Watches files.
`,
      plain: `@acme/file_path   1.2.3                                   Paths of files.
@acme/file_path   1.2.3 (the platform refused its proof)  Paths of files.
@acme/file_watch  no version to add                       Watches files.
`,
    },
    {
      title: 'says below the matches that more packages match',
      result: { packages: [fileListing], hasMorePackages: true },
      person: `
  @acme/file_path   1.2.3   Paths of files.

  More packages match. Add --all to see the rest or another word to narrow the search.
`,
      plain: `@acme/file_path  1.2.3  Paths of files.
More packages match. Add --all to see the rest or another word to narrow the search.
`,
    },
    {
      title: 'lists the similar names below their heading',
      result: { query: 'flie', similarPackages: [fileListing] },
      person: `
  No package matches "flie"

  Similar names
    @acme/file_path   1.2.3   Paths of files.
`,
      plain: `No package matches "flie"

Similar names:
  @acme/file_path  1.2.3  Paths of files.
`,
    },
    {
      title: 'reports an empty registry without quoting an empty query',
      result: { query: '', keyword: null },
      person: '\n  The registry has no packages\n',
      plain: 'The registry has no packages\n',
    },
    {
      title: 'names the words when no package matches them',
      result: { query: 'file', keyword: null },
      person: '\n  No package matches "file"\n',
      plain: 'No package matches "file"\n',
    },
    {
      title: 'names the keyword when no package has it',
      result: { query: '', keyword: toKeyword('http') },
      person: '\n  No package has the keyword "http"\n',
      plain: 'No package has the keyword "http"\n',
    },
    {
      title: 'names the keyword and the words when no package with the keyword matches them',
      result: { query: 'file', keyword: toKeyword('http') },
      person: '\n  No package with the keyword "http" matches "file"\n',
      plain: 'No package with the keyword "http" matches "file"\n',
    },
  ])('$title', (example) =>
  {
    expect(drawSpecResult(searchCommand, buildSearchResult(example.result))).toEqual({
      person: example.person,
      plain: example.plain,
    });
  });

  it('writes nothing to the terminal', async () =>
  {
    const writes = await countTerminalWrites(() =>
    {
      return runSearch({ positionals: ['file'], answers: [buildFoundAnswer({ packages: [fileListing] })] });
    });

    expect(writes).toBe(0);
  });

  it('uses the score and bells of each listing without asking for them separately', async () =>
  {
    const packages = [
      { ...fileListing, score: 87, scoreTenths: 874, bellCount: 1234, starCount: 1234 },
      { ...fileListing, score: 0, scoreTenths: 0, bellCount: 0, starCount: 0 },
      { ...fileListing, score: 87 },
      fileWatchListing,
    ];
    const run = await runSearch({ positionals: ['file'], answers: [buildFoundAnswer({ packages: packages })] });

    expect(run.requestedUrls).toHaveLength(1);
    expect(run.outcome).toEqual({ success: true, value: buildSearchResult({ packages: packages }) });
    const drawn = drawSpecResult(searchCommand, buildSearchResult({ packages: packages }));

    for (const text of [drawn.plain, drawn.person])
    {
      expect(text).toMatch(/Package +Version +Score +Bells +Description/u);
      expect(text).toMatch(/1\.2\.3 +87\.4 +1,234 +Paths/u);
      expect(text).toMatch(/1\.2\.3 +0\.0 +0 +Paths/u);
      expect(text).toMatch(/1\.2\.3 +87 +- +Paths/u);
      expect(text).toMatch(/no version to add +- +- +Watches/u);
    }
  });

  it('shows the same facts in a narrow terminal and leaves the table of a pipe unchanged', () =>
  {
    const result = buildSearchResult({
      packages: [{ ...fileListing, scoreTenths: 874, bellCount: 1234, starCount: 1234 }],
    });
    const narrow = drawSpecResult(searchCommand, result, { columns: 40 });

    expect(narrow.person).toContain(`  Package       @acme/file_path
  Version       1.2.3
  Score         87.4
  Bells         1,234
  Description   Paths of files.`);
    expect(narrow.plain).toBe(drawSpecResult(searchCommand, result).plain);
  });

  it('shows only the columns the registry sends, including for similar names', () =>
  {
    const result = buildSearchResult({
      packages: [{ ...fileListing, score: 100, scoreTenths: 1000 }],
      similarPackages: [{ ...fileWatchListing, bellCount: 5, starCount: 5 }],
    });
    const drawn = drawSpecResult(searchCommand, result);

    for (const text of [drawn.plain, drawn.person])
    {
      expect(text).toMatch(/Package +Version +Score +Description/u);
      expect(text).toMatch(/1\.2\.3 +100\.0 +Paths/u);
      expect(text).toMatch(/Package +Version +Bells +Description/u);
      expect(text).toMatch(/no version to add +5 +Watches/u);
    }
  });

  it('explains why a version without acceptance can appear beside a score', () =>
  {
    const scored = { ...refusedListing, score: 88 };
    const result = buildSearchResult({ packages: [scored], similarPackages: [scored] });
    const drawn = drawSpecResult(searchCommand, result);

    for (const text of [drawn.plain, drawn.person])
    {
      expect(text.match(/newest accepted version/gu)).toHaveLength(1);
      expect(text).toContain('the platform refused its proof');
    }
  });
});
