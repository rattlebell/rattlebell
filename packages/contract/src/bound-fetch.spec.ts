import { describe, expect, it } from 'vitest';

import { buildEndingFetch, forbidRedirects } from './bound-fetch.ts';

const REQUEST_URL = 'https://r.test/file';

describe('buildEndingFetch', () =>
{
  it('ends each request with the signal, and one with a signal of its own with that one too', async () =>
  {
    const signals: (AbortSignal | null | undefined)[] = [];
    const canceller = new AbortController();
    const initCanceller = new AbortController();
    const requestCanceller = new AbortController();
    const endingFetch = buildEndingFetch((_input, init) =>
    {
      signals.push(init?.signal);

      return Promise.resolve(new Response());
    }, canceller.signal);

    const listAborted = (): (boolean | undefined)[] => signals.map((signal) => signal?.aborted);

    await endingFetch(REQUEST_URL);
    await endingFetch(REQUEST_URL, { signal: initCanceller.signal });
    await endingFetch(new Request(REQUEST_URL, { signal: requestCanceller.signal }));

    expect(listAborted()).toEqual([false, false, false]);

    initCanceller.abort();

    expect(listAborted()).toEqual([false, true, false]);

    requestCanceller.abort();

    expect(listAborted()).toEqual([false, true, true]);

    canceller.abort();

    expect(listAborted()).toEqual([true, true, true]);
  });
});

describe('forbidRedirects', () =>
{
  it('keeps what else a request says', async () =>
  {
    const inits: (RequestInit | undefined)[] = [];
    const fetchFile = forbidRedirects((_input, init) =>
    {
      inits.push(init);

      return Promise.resolve(new Response());
    });

    await fetchFile(REQUEST_URL, { headers: { accept: 'text/plain' }, redirect: 'follow' });

    expect(inits).toEqual([{ headers: { accept: 'text/plain' }, redirect: 'error' }]);
  });
});
