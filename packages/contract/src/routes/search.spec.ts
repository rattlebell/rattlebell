import { describe, expect, it } from 'vitest';

import { PACKAGE_SEARCH_OFFSET_MAX } from '../limits.ts';
import { searchRoutes } from './search.ts';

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
