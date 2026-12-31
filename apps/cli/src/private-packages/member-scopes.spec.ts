import { describe, expect, it, vi } from 'vitest';

import type { BellErrorCode, BellResult } from '@rattlebell/contract/errors';
import type { MemberScopes } from '@rattlebell/contract/routes/members';

import { packageNameSchema, scopeSchema } from '@rattlebell/contract/names';

import type { ReadingToken } from './reading-token.ts';

import { decideMemberScopes, isScopeReadable, noMemberScopes } from './member-scopes.ts';

const origins: ReadingToken['origin'][] = ['read-token', 'environment-token', 'login'];

const buildRefusal = (code: BellErrorCode): BellResult<MemberScopes> =>
{
  return { success: false, error: { code: code, message: `The registry answered ${code}.`, fix: `Fix ${code}.` } };
};

const acmeScopes = { success: true as const, value: { scopes: [{ scope: scopeSchema.parse('acme') }] } };
const withoutScopes = { success: true, value: noMemberScopes };

const specRegistry = { registryUrl: 'https://r.test', loginCall: 'bell login --registry https://r.test' };

describe('isScopeReadable', () =>
{
  it.each([
    { name: 'acme__secret', isReadable: true },
    { name: 'other__secret', isReadable: false },
  ])('answers $isReadable for $name where the run reads the scope acme', async ({ name, isReadable }) =>
  {
    const readable = await isScopeReadable(packageNameSchema.parse(name), () => Promise.resolve(acmeScopes));

    expect(readable).toEqual({ success: true, value: isReadable });
  });

  it('loads no scopes for a name without one', async () =>
  {
    const loadMemberScopes = vi.fn(() => Promise.resolve(acmeScopes));

    expect(await isScopeReadable(packageNameSchema.parse('json'), loadMemberScopes)).toEqual({
      success: true,
      value: false,
    });
    expect(loadMemberScopes).not.toHaveBeenCalled();
  });

  it('answers the failure to load the scopes', async () =>
  {
    const failure = buildRefusal('internal');

    expect(await isScopeReadable(packageNameSchema.parse('acme__secret'), () => Promise.resolve(failure))).toEqual(
      failure,
    );
  });
});

describe('decideMemberScopes', () =>
{
  it.each(origins)('takes the scopes the registry lists for a token of the origin %s', (origin) =>
  {
    expect(decideMemberScopes({ ...specRegistry, answer: acmeScopes, origin: origin })).toEqual({
      result: acmeScopes,
      notice: null,
    });
  });

  it.each(origins.flatMap((origin) =>
  {
    return (['not-found', 'token-kind-refused'] as const).map((code) => ({ origin: origin, code: code }));
  }))('reads no scope and tells nothing after $code for a token of the origin $origin', ({ origin, code }) =>
  {
    expect(decideMemberScopes({ ...specRegistry, answer: buildRefusal(code), origin: origin })).toEqual({
      result: withoutScopes,
      notice: null,
    });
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

    expect(decideMemberScopes({ ...specRegistry, answer: answer, origin: origin })).toEqual({
      result: answer,
      notice: null,
    });
  });

  it('fails for a refused read token, and names its variable in the fix', () =>
  {
    const { result, notice } = decideMemberScopes({
      ...specRegistry,
      answer: buildRefusal('unauthenticated'),
      origin: 'read-token',
    });

    expect(result).toMatchObject({
      success: false,
      error: { code: 'unauthenticated', fix: expect.stringContaining('RATTLEBELL_READ_TOKEN') as unknown },
    });
    expect(notice).toBeNull();
  });

  it.each(
    [
      { origin: 'environment-token', text: 'RATTLEBELL_TOKEN' },
      { origin: 'login', text: `Run \`${specRegistry.loginCall}\` to log in again.` },
    ] as const,
  )('goes on without scopes after a refused token of the origin $origin, with a notice of $text', (params) =>
  {
    const { result, notice } = decideMemberScopes({
      ...specRegistry,
      answer: buildRefusal('unauthenticated'),
      origin: params.origin,
    });

    expect(result).toEqual(withoutScopes);
    expect(notice).toContain('reads no private packages');
    expect(notice).toContain(params.text);
  });
});
