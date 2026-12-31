import { describe, expect, it } from 'vitest';

import { findReadingToken } from './reading-token.ts';

describe('findReadingToken', () =>
{
  it.each([
    { title: 'none in a run without a token', env: {}, token: null, expected: null },
    { title: 'the stored login', env: {}, token: 'login', expected: { origin: 'login', secret: 'login' } },
    {
      title: 'the token of RATTLEBELL_TOKEN',
      env: { RATTLEBELL_TOKEN: 'ci' },
      token: 'ci',
      expected: { origin: 'environment-token', secret: 'ci' },
    },
    {
      title: 'the read token before every other one',
      env: { RATTLEBELL_TOKEN: 'ci', RATTLEBELL_READ_TOKEN: 'read' },
      token: 'ci',
      expected: { origin: 'read-token', secret: 'read' },
    },
    {
      title: 'the read token alone',
      env: { RATTLEBELL_READ_TOKEN: 'read' },
      token: null,
      expected: { origin: 'read-token', secret: 'read' },
    },
    {
      title: 'the stored login where both variables are empty',
      env: { RATTLEBELL_TOKEN: '', RATTLEBELL_READ_TOKEN: '' },
      token: 'login',
      expected: { origin: 'login', secret: 'login' },
    },
  ])('takes $title', ({ env, token, expected }) =>
  {
    expect(findReadingToken({ env: env, token: token })).toEqual(expected);
  });
});
