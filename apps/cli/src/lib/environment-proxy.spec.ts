import http from 'node:http';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { withEnvironmentProxy } from './environment-proxy.ts';

const registry = 'https://r.test/api/v1/toolchain-list';
const proxy = 'http://proxy.test:8080';
const dispatch = vi.fn<typeof fetch>(() => Promise.resolve(new Response('answer')));
const restore = vi.fn<() => void>();

afterEach(() =>
{
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('withEnvironmentProxy', () =>
{
  it.each([
    {},
    { NO_PROXY: 'localhost' },
    { HTTP_PROXY: '', HTTPS_PROXY: '' },
    { NODE_USE_ENV_PROXY: '0', HTTPS_PROXY: proxy },
    { NODE_USE_ENV_PROXY: '1', HTTP_PROXY: proxy },
  ])('leaves the process in charge for %j', async (env) =>
  {
    vi.stubGlobal('fetch', dispatch);
    const set = vi.spyOn(http, 'setGlobalProxyFromEnv').mockReturnValue(restore);

    await withEnvironmentProxy(env, (start) => start(registry));

    expect(set).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledOnce();
    expect(restore).not.toHaveBeenCalled();
  });

  it('does not need a usable proxy until the command sends a request', async () =>
  {
    const set = vi.spyOn(http, 'setGlobalProxyFromEnv').mockReturnValue(restore);

    await withEnvironmentProxy({ HTTP_PROXY: 'invalid' }, () => Promise.resolve());

    expect(set).not.toHaveBeenCalled();
  });

  it('sets only the network options once for concurrent requests, and restores them on success', async () =>
  {
    vi.stubGlobal('fetch', dispatch);
    const set = vi.spyOn(http, 'setGlobalProxyFromEnv').mockReturnValue(restore);
    const env = {
      http_proxy: proxy,
      HTTPS_PROXY: 'http://second.test:8000',
      no_proxy: 'localhost,127.0.0.1',
      HTTP_PROXY: 'http://unused.test',
      RATTLEBELL_HOME: '/home',
    };

    await withEnvironmentProxy(env, async (start) =>
    {
      await Promise.all([start(registry), start(registry, { method: 'PUT' })]);
      expect(restore).not.toHaveBeenCalled();
    });

    expect(set).toHaveBeenCalledExactlyOnceWith({
      HTTP_PROXY: proxy,
      HTTPS_PROXY: env.HTTPS_PROXY,
      NO_PROXY: env.no_proxy,
    });
    expect(set).toHaveBeenCalledBefore(dispatch);
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(restore).toHaveBeenCalledOnce();
  });

  it('restores the original dispatcher after a failed request too', async () =>
  {
    vi.stubGlobal('fetch', dispatch.mockRejectedValueOnce(new Error('interrupted')));
    vi.spyOn(http, 'setGlobalProxyFromEnv').mockReturnValue(restore);

    await expect(withEnvironmentProxy({ https_proxy: proxy }, (start) => start(registry))).rejects.toThrow(
      'interrupted',
    );

    expect(restore).toHaveBeenCalledOnce();
  });

  it('sends nothing when the proxy is malformed and keeps its value out of the error', async () =>
  {
    vi.stubGlobal('fetch', dispatch);
    vi.spyOn(http, 'setGlobalProxyFromEnv').mockImplementation(() =>
    {
      throw new Error('invalid proxy with private details');
    });

    await expect(withEnvironmentProxy({ HTTP_PROXY: proxy }, (start) => start(registry))).rejects.toMatchObject({
      message: 'Invalid proxy configuration.',
      cause: { code: 'ERR_PROXY_INVALID_CONFIG' },
    });
    expect(dispatch).not.toHaveBeenCalled();
  });
});
