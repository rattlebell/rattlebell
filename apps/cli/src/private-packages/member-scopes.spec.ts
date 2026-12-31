import { describe, expect, it } from 'vitest';

import type { BellErrorCode, BellResult } from '@rattlebell/contract/errors';

import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { scopeSchema } from '@rattlebell/contract/names';

import type { MemberScopes } from './member-scopes.ts';
import type { ReadingToken } from './reading-token.ts';

import { decideMemberScopes, noMemberScopes } from './member-scopes.ts';

const origins: ReadingToken['origin'][] = ['read-token', 'environment-token', 'login'];

const buildRefusal = (code: BellErrorCode): BellResult<MemberScopes> =>
{
  return { success: false, error: { code: code, message: `The registry answered ${code}.`, fix: `Fix ${code}.` } };
};

const withoutScopes = { success: true, value: noMemberScopes };

describe('decideMemberScopes', () =>
{
  it.each(origins)('takes the scopes the registry lists for a token of the origin %s', (origin) =>
  {
    const answer = { success: true as const, value: { scopes: [{ scope: scopeSchema.parse('acme') }] } };

    expect(decideMemberScopes({ answer: answer, origin: origin, registryUrl: DEFAULT_REGISTRY_URL })).toEqual({
      result: answer,
      notice: null,
    });
  });

  it.each(origins.flatMap((origin) =>
  {
    return (['not-found', 'token-kind-refused'] as const).map((code) => ({ origin: origin, code: code }));
  }))('reads no scope and tells nothing after $code for a token of the origin $origin', ({ origin, code }) =>
  {
    expect(
      decideMemberScopes({ answer: buildRefusal(code), origin: origin, registryUrl: DEFAULT_REGISTRY_URL }),
    ).toEqual({ result: withoutScopes, notice: null });
  });

  it.each(origins.flatMap((origin) =>
  {
    return (['rate-limited', 'internal', 'registry-unreachable'] as const).map((code) =>
    {
      return { origin: origin, code: code };
    });
  }))('answers $code as it is for a token of the origin $origin', ({ origin, code }) =>
  {
    const answer = buildRefusal(code);

    expect(decideMemberScopes({ answer: answer, origin: origin, registryUrl: DEFAULT_REGISTRY_URL })).toEqual({
      result: answer,
      notice: null,
    });
  });

  it('fails for a refused read token, and names its variable in the fix', () =>
  {
    const { result, notice } = decideMemberScopes({
      answer: buildRefusal('unauthenticated'),
      origin: 'read-token',
      registryUrl: DEFAULT_REGISTRY_URL,
    });

    expect(result).toMatchObject({
      success: false,
      error: { code: 'unauthenticated', fix: expect.stringContaining('RATTLEBELL_READ_TOKEN') as unknown },
    });
    expect(notice).toBeNull();
  });

  it.each(
    [
      { origin: 'environment-token', registryUrl: DEFAULT_REGISTRY_URL, text: 'RATTLEBELL_TOKEN' },
      { origin: 'login', registryUrl: DEFAULT_REGISTRY_URL, text: '`bell login`' },
      { origin: 'login', registryUrl: 'https://r.test', text: '`bell login --registry https://r.test`' },
    ] as const,
  )('goes on without scopes after a refused token of the origin $origin, with a notice of $text', (params) =>
  {
    const { result, notice } = decideMemberScopes({
      answer: buildRefusal('unauthenticated'),
      origin: params.origin,
      registryUrl: params.registryUrl,
    });

    expect(result).toEqual(withoutScopes);
    expect(notice).toContain('reads no private packages');
    expect(notice).toContain(params.text);
  });
});
