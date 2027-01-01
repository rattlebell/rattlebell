import { setTimeout as waitFor } from 'node:timers/promises';

import { buildEndingFetch } from '@rattlebell/contract/bound-fetch';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildRegistryFetch, buildRepeatingFetch } from './registry-fetch.ts';

vi.mock('node:timers/promises', { spy: true });

const REGISTRY = 'https://registry.test';
const ADDRESS = `${REGISTRY}/api/v1/packages`;

const connectionFault = (code: string): Error =>
{
  return new TypeError('fetch failed', { cause: Object.assign(new Error(), { code: code }) });
};

beforeEach(() =>
{
  vi.useFakeTimers();
  vi.mocked(waitFor).mockReset();
});

afterEach(() =>
{
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('buildRepeatingFetch', () =>
{
  const STORAGE_ADDRESS = 'https://storage.test/file?signature=s';

  it('repeats a GET of any host with its options, and no write', async () =>
  {
    const answer = new Response('file');
    const start = vi.fn<typeof fetch>().mockRejectedValueOnce(connectionFault('ECONNRESET'))
      .mockResolvedValueOnce(answer).mockResolvedValueOnce(new Response(null, { status: 503 }));
    const repeat = buildRepeatingFetch(start);
    vi.mocked(waitFor).mockResolvedValue(undefined);

    expect(await repeat(STORAGE_ADDRESS, { redirect: 'error' })).toBe(answer);
    expect(start).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenLastCalledWith(STORAGE_ADDRESS, expect.objectContaining({ redirect: 'error' }));

    expect((await repeat(STORAGE_ADDRESS, { method: 'PUT' })).status).toBe(503);
    expect(start).toHaveBeenCalledTimes(3);
  });

  it('sends no further request once the fetch it stands on was ended by its caller', async () =>
  {
    const controller = new AbortController();
    const start = vi.fn<typeof fetch>((_input, init) =>
    {
      init?.signal?.throwIfAborted();
      controller.abort();

      return Promise.resolve(new Response(null, { status: 503 }));
    });
    vi.mocked(waitFor).mockResolvedValue(undefined);
    const repeat = buildRepeatingFetch(buildEndingFetch(start, controller.signal));

    await expect(repeat(STORAGE_ADDRESS)).rejects.toMatchObject({ name: 'AbortError' });
    expect(start).toHaveBeenCalledTimes(2);
  });
});

describe('buildRegistryFetch', () =>
{
  it('retries a broken connection and a temporary outage with increasing delays, closing the unused body', async () =>
  {
    const closed = vi.fn();
    const refusal = new Response(new ReadableStream({ cancel: closed }), { status: 503 });
    const answer = new Response('yes');
    const start = vi.fn<typeof fetch>().mockRejectedValueOnce(connectionFault('ECONNRESET'))
      .mockResolvedValueOnce(refusal).mockResolvedValueOnce(answer);
    const read = buildRegistryFetch(start, REGISTRY);
    vi.mocked(waitFor).mockResolvedValue(undefined);
    const result = await read(ADDRESS, { method: 'GET', headers: { accept: 'application/json' } });

    expect(vi.mocked(waitFor).mock.calls.map(([ms]) => ms)).toEqual([250, 1000]);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(result).toBe(answer);
    expect(start).toHaveBeenCalledTimes(3);
    expect(start).toHaveBeenLastCalledWith(
      ADDRESS,
      expect.objectContaining({ headers: { accept: 'application/json' } }),
    );
  });

  it.each([408, 429, 500, 502, 503, 504])('returns the last status %i with its body readable', async (status) =>
  {
    const start = vi.fn<typeof fetch>(() => Promise.resolve(new Response('last answer', { status: status })));
    vi.mocked(waitFor).mockResolvedValue(undefined);
    const result = await buildRegistryFetch(start, REGISTRY)(new URL(ADDRESS));

    expect(start).toHaveBeenCalledTimes(3);
    expect(await result.text()).toBe('last answer');
  });

  it.each(['2', 'Tue, 29 Dec 2026 10:00:02 GMT'])('waits for Retry-After %s', async (after) =>
  {
    vi.setSystemTime(new Date('2026-12-29T10:00:00Z'));
    const start = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': after } }))
      .mockResolvedValueOnce(new Response());
    vi.mocked(waitFor).mockResolvedValue(undefined);
    const result = await buildRegistryFetch(start, REGISTRY)(ADDRESS);

    expect(vi.mocked(waitFor).mock.calls.map(([ms]) => ms)).toEqual([2000]);
    expect(result.ok).toBe(true);
  });

  it('leaves a long Retry-After to the caller without asking too soon', async () =>
  {
    const answer = new Response(null, { status: 503, headers: { 'Retry-After': '60' } });
    const start = vi.fn<typeof fetch>().mockResolvedValue(answer);

    expect(await buildRegistryFetch(start, REGISTRY)(ADDRESS)).toBe(answer);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('does not repeat a publish, an upload, a request to another host or a missing version', async () =>
  {
    const start = vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status: 503 })));
    const read = buildRegistryFetch(start, REGISTRY);

    await read(ADDRESS, { method: 'POST', body: 'publish' });
    await read(new Request(ADDRESS, { method: 'PUT', body: 'archive' }));
    await read('https://registry.test.example/file');
    start.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await read(ADDRESS);
    expect(start).toHaveBeenCalledTimes(4);
  });

  it('does not repeat a failure of a certificate or a write that lost the connection', async () =>
  {
    const start = vi.fn<typeof fetch>().mockRejectedValueOnce(connectionFault('CERT_HAS_EXPIRED'))
      .mockRejectedValueOnce(connectionFault('ECONNRESET'));
    const read = buildRegistryFetch(start, REGISTRY);

    await expect(read(ADDRESS)).rejects.toThrow('fetch failed');
    await expect(read(ADDRESS, { method: 'POST' })).rejects.toThrow('fetch failed');
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('ends a wait on cancellation and sends no further request', async () =>
  {
    const controller = new AbortController();
    const start = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 502 }));
    const read = buildEndingFetch(buildRegistryFetch(start, REGISTRY), controller.signal);
    const result = read(ADDRESS);

    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(start).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('bounds time to the headers of a download without cutting its transfer short', async () =>
  {
    const start = vi.fn<typeof fetch>().mockResolvedValue(new Response('file'));
    const read = buildRegistryFetch(start, REGISTRY);
    await read(ADDRESS);
    const signal = start.mock.calls[0]?.[1]?.signal;

    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(signal?.aborted).toBe(false);
  });

  it('keeps the JSON body under the same deadline after the headers arrive', async () =>
  {
    const clock = new AbortController();
    const deadline = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(clock.signal);
    const start = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'));
    const read = buildRegistryFetch(start, REGISTRY);
    await read(ADDRESS, { headers: { accept: 'application/json' } });

    expect(deadline).toHaveBeenCalledWith(30_000);
    clock.abort();
    expect(start.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it('ends a stalled read and never repeats it after the deadline', async () =>
  {
    const start = vi.fn<typeof fetch>((_input, init) =>
      new Promise((_resolve, reject) =>
      {
        init?.signal?.addEventListener('abort', () => reject(new Error('ended')));
      })
    );
    const result = buildRegistryFetch(start, REGISTRY)(ADDRESS);
    const check = expect(result).rejects.toThrow('ended');

    await vi.advanceTimersByTimeAsync(30_000);
    await check;
    expect(start).toHaveBeenCalledTimes(1);
  });
});
