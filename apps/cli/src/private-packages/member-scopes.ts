import type { BellResult } from '@rattlebell/contract/errors';
import type { Scope } from '@rattlebell/contract/names';

import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';

import type { ReadingToken } from './reading-token.ts';

// The scopes whose private packages this run reads, in the form of the registry.
export type MemberScopes = { scopes: { scope: Scope; }[]; };

export const noMemberScopes: MemberScopes = { scopes: [] };

type MemberScopesDecision = {
  result: BellResult<MemberScopes>;
  // What the person learns of a token the run goes on without.
  notice: string | null;
};

const decideWithoutScopes = (notice: string | null): MemberScopesDecision =>
{
  return { result: { success: true, value: noMemberScopes }, notice: notice };
};

const formatLoginCall = (registryUrl: string): string =>
{
  return registryUrl === DEFAULT_REGISTRY_URL ? 'bell login' : `bell login --registry ${registryUrl}`;
};

// A refused login breaks no install of public packages. A read token is set for private packages alone, so its refusal
// is the answer.
const decideRefusedToken = (origin: ReadingToken['origin'], registryUrl: string): MemberScopesDecision =>
{
  switch (origin)
  {
    case 'read-token':
      return {
        result: {
          success: false,
          error: {
            code: 'unauthenticated',
            message: `The registry ${registryUrl} refused the read token of RATTLEBELL_READ_TOKEN.`,
            fix:
              'Set RATTLEBELL_READ_TOKEN to a read token that has not run out, or unset it to read without private packages, then run the command again.',
          },
        },
        notice: null,
      };
    case 'environment-token':
      return decideWithoutScopes(
        'The registry refused the token of RATTLEBELL_TOKEN, so this run reads no private packages. Set RATTLEBELL_TOKEN to a token that has not run out, or unset it.',
      );
    case 'login':
      return decideWithoutScopes(
        `The registry refused the stored login, so this run reads no private packages. Run \`${
          formatLoginCall(registryUrl)
        }\` to log in again.`,
      );
  }
};

// What the run takes from the answer of the registry to listMemberScopes.
export const decideMemberScopes = (params: {
  answer: BellResult<MemberScopes>;
  origin: ReadingToken['origin'];
  registryUrl: string;
}): MemberScopesDecision =>
{
  if (params.answer.success)
  {
    return { result: params.answer, notice: null };
  }

  const { code } = params.answer.error;

  // A registry without the member routes holds no private package, and a ci token reads none.
  if (code === 'not-found' || code === 'token-kind-refused')
  {
    return decideWithoutScopes(null);
  }

  return code === 'unauthenticated'
    ? decideRefusedToken(params.origin, params.registryUrl)
    : { result: params.answer, notice: null };
};
