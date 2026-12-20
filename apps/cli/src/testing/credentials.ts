import type { CredentialsStore } from '../lib/credentials.ts';

export type FakeCredentials = {
  store: CredentialsStore;
  tokens: Map<string, string>;
  // Each call as `load <url>`, `save <url>`, or `delete <url>`, never with the token.
  calls: string[];
};

// An in-memory store of tokens by registry URL, starting from initialTokens.
export const buildFakeCredentials = (initialTokens?: Record<string, string>): FakeCredentials =>
{
  const tokens = new Map<string, string>(Object.entries(initialTokens ?? {}));
  const calls: string[] = [];

  const store: CredentialsStore = {
    loadToken: (registryUrl) =>
    {
      calls.push(`load ${registryUrl}`);

      return Promise.resolve({ success: true, value: tokens.get(registryUrl) ?? null });
    },
    saveToken: (params) =>
    {
      calls.push(`save ${params.registryUrl}`);
      tokens.set(params.registryUrl, params.token);

      return Promise.resolve({ success: true, value: null });
    },
    deleteToken: (registryUrl) =>
    {
      calls.push(`delete ${registryUrl}`);
      tokens.delete(registryUrl);

      return Promise.resolve({ success: true, value: null });
    },
  };

  return { store: store, tokens: tokens, calls: calls };
};
