import { describe, expect, it } from 'vitest';

import { buildSpecFoundFunction } from '../function-search.fixtures.ts';
import { FUNCTION_SEARCH_OFFSET_MAX, PACKAGE_RANKING_OFFSET_MAX, PACKAGE_SEARCH_OFFSET_MAX } from '../limits.ts';
import { packageRankings, searchRoutes } from './search.ts';

describe('the request of findPackages', () =>
{
  const requestSchema = searchRoutes.findPackages.request;

  it('needs a query alone', () =>
  {
    expect(requestSchema.parse({ query: ' My-JSON ' })).toEqual({ query: 'my_json', keyword: null, cursor: null });
    expect(requestSchema.safeParse({}).success).toBe(false);
  });

  it('takes a typed keyword and the cursor of a page', () =>
  {
    expect(requestSchema.parse({ query: 'json', keyword: 'Machine Learning', cursor: '20' })).toEqual({
      query: 'json',
      keyword: 'machine-learning',
      cursor: 20,
    });
  });

  it('refuses a page past the last one the search answers', () =>
  {
    const cursor = String(PACKAGE_SEARCH_OFFSET_MAX + 1);

    expect(requestSchema.safeParse({ query: 'json', cursor: cursor }).success).toBe(false);
  });
});

describe('the request of rankPackages', () =>
{
  const requestSchema = searchRoutes.rankPackages.request;

  it.each(packageRankings)('needs the ranking %s alone', (ranking) =>
  {
    expect(requestSchema.parse({ ranking: ranking })).toEqual({ ranking: ranking, keyword: null, cursor: null });
  });

  it.each([{}, { ranking: 'oldest' }])('refuses %j, which names no ranking', (request) =>
  {
    expect(requestSchema.safeParse(request).success).toBe(false);
  });

  it('takes a typed keyword and the cursor of a page', () =>
  {
    expect(requestSchema.parse({ ranking: 'score', keyword: 'Machine Learning', cursor: '50' })).toEqual({
      ranking: 'score',
      keyword: 'machine-learning',
      cursor: 50,
    });
  });

  it('refuses a page past the last one a ranking answers', () =>
  {
    const cursor = String(PACKAGE_RANKING_OFFSET_MAX + 1);

    expect(requestSchema.safeParse({ ranking: 'score', cursor: cursor }).success).toBe(false);
  });
});

describe('the request of findFunctions', () =>
{
  const requestSchema = searchRoutes.findFunctions.request;

  it.each([
    [{ query: ' Is_Sorted ' }, { query: 'is_sorted' }],
    [{ takes: '&[_]' }, { takes: '&[' }],
    [{ returns: 'Option<usize>' }, { returns: 'option<usize>' }],
  ])('needs a query or a type alone, such as %j', (request, parsed) =>
  {
    expect(requestSchema.parse(request)).toEqual({
      query: null,
      takes: null,
      returns: null,
      within: 'function',
      cursor: null,
      ...parsed,
    });
  });

  it.each([
    { fault: 'neither words nor a type', request: {} },
    { fault: 'a scope alone', request: { within: 'clause' } },
    { fault: 'an unknown scope', request: { query: 'sorted', within: 'package' } },
    {
      fault: 'a page past the last one the search answers',
      request: { query: 'sorted', cursor: String(FUNCTION_SEARCH_OFFSET_MAX + 1) },
    },
  ])('refuses $fault', (testCase) =>
  {
    expect(requestSchema.safeParse(testCase.request).success).toBe(false);
  });

  it.each([
    { request: {}, message: 'asks for neither a word nor a type' },
    { request: { query: 'sorted', within: 'package' }, message: 'is not function or clause' },
    { request: { takes: '_' }, message: 'holds nothing to compare' },
    { request: { returns: 'k'.repeat(101) }, message: 'holds more than 100 characters' },
  ])('says of a refused request that it $message', ({ request, message }) =>
  {
    expect(requestSchema.safeParse(request).error?.issues.map((issue) => issue.message)).toEqual([message]);
  });
});

describe('the answer of findFunctions', () =>
{
  const responseSchema = searchRoutes.findFunctions.response;
  const page = { functions: [buildSpecFoundFunction()], isPartial: false, nextCursor: null };

  it('reads a function with its contract and its findings', () =>
  {
    expect(responseSchema.parse(page)).toEqual(page);
  });

  it('leaves out a finding whose claim or state this reader does not know', () =>
  {
    const [found] = page.functions;
    const findings = [
      { claim: 'never-panics', state: 'proved' },
      { claim: 'constant-time', state: 'proved' },
      { claim: 'terminates', state: 'doubted' },
    ];

    expect(responseSchema.parse({ ...page, functions: [{ ...found, findings: findings }] }).functions[0]?.findings)
      .toEqual([{ claim: 'never-panics', state: 'proved' }]);
  });
});
