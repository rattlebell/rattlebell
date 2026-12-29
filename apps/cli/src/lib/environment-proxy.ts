import http from 'node:http';

// Only the command-line entry owns the process. A library caller of the registry client keeps its own fetch.
// The npm package also runs on Node releases from before setGlobalProxyFromEnv.
export const withEnvironmentProxy = async <T>(
  env: Readonly<Record<string, string | undefined>>,
  run: (startRequest: typeof fetch) => Promise<T>,
): Promise<T> =>
{
  const httpProxy = env['http_proxy'] ?? env['HTTP_PROXY'] ?? '';
  const httpsProxy = env['https_proxy'] ?? env['HTTPS_PROXY'] ?? '';

  if (
    (httpProxy === '' && httpsProxy === '') || env['NODE_USE_ENV_PROXY'] === '0' || env['NODE_USE_ENV_PROXY'] === '1'
    || typeof http.setGlobalProxyFromEnv !== 'function'
  )
  {
    return run(fetch);
  }

  const proxy: { restore?: () => void; } = {};

  // Configure the dispatcher once, before the first request. A local command needs no working proxy.
  const startRequest: typeof fetch = (input, init) =>
  {
    try
    {
      proxy.restore ??= http.setGlobalProxyFromEnv({
        HTTP_PROXY: httpProxy,
        HTTPS_PROXY: httpsProxy,
        NO_PROXY: env['no_proxy'] ?? env['NO_PROXY'] ?? '',
      });
    }
    catch
    {
      // The exception from Node can include the proxy URL. Never fall back to a direct request here.
      const cause = Object.assign(new Error(), { code: 'ERR_PROXY_INVALID_CONFIG' });

      return Promise.reject(new TypeError('Invalid proxy configuration.', { cause: cause }));
    }

    return fetch(input, init);
  };

  try
  {
    return await run(startRequest);
  }
  finally
  {
    proxy.restore?.();
  }
};
