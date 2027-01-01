import { describe, expect, it } from 'vitest';

import type { RegistryToken } from './reading-token.ts';

import { findEnvironmentToken, findReadingToken, registryTokenNames } from './reading-token.ts';

describe('findEnvironmentToken', () =>
{
  it.each(registryTokenNames)('answers the token of %s, and null where it is empty or not set', (name) =>
  {
    expect(findEnvironmentToken({ [name]: 'secret' }, name)).toBe('secret');
    expect(findEnvironmentToken({ [name]: '' }, name)).toBeNull();
    expect(findEnvironmentToken({}, name)).toBeNull();
  });
});

describe('findReadingToken', () =>
{
  const login: RegistryToken = { origin: 'login', secret: 'login' };
  const environmentToken: RegistryToken = { origin: 'environment-token', secret: 'ci' };
  const readToken = { origin: 'read-token', secret: 'read' };

  it.each([
    { title: 'none in a run without a token', env: {}, token: null, expected: null },
    { title: 'the stored login', env: {}, token: login, expected: login },
    { title: 'the token of the environment', env: {}, token: environmentToken, expected: environmentToken },
    {
      title: 'the origin of the token as it is given, whatever RATTLEBELL_TOKEN holds',
      env: { RATTLEBELL_TOKEN: 'ci' },
      token: login,
      expected: login,
    },
    {
      title: 'the read token before every other one',
      env: { RATTLEBELL_READ_TOKEN: 'read' },
      token: environmentToken,
      expected: readToken,
    },
    { title: 'the read token alone', env: { RATTLEBELL_READ_TOKEN: 'read' }, token: null, expected: readToken },
    {
      title: 'the stored login where the read token is empty',
      env: { RATTLEBELL_READ_TOKEN: '' },
      token: login,
      expected: login,
    },
  ])('takes $title', ({ env, token, expected }) =>
  {
    expect(findReadingToken({ env: env, token: token })).toEqual(expected);
  });
});
