import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { MemberScopes } from '@rattlebell/contract/routes/members';

import { getPackageScope } from '@rattlebell/contract/names';

import type { ReadingToken } from './reading-token.ts';

export const noMemberScopes: MemberScopes = { scopes: [] };

// Whether the run reads the private packages of the scope of the name. A name without a scope loads nothing.
export const isScopeReadable = async (
  name: PackageName,
  loadMemberScopes: () => Promise<BellResult<MemberScopes>>,
): Promise<BellResult<boolean>> =>
{
  const scope = getPackageScope(name);

  if (scope === null)
  {
    return { success: true, value: false };
  }

  const memberScopes = await loadMemberScopes();

  return memberScopes.success
    ? { success: true, value: memberScopes.value.scopes.some((entry) => entry.scope === scope) }
    : memberScopes;
};

type MemberScopesDecision = {
  result: BellResult<MemberScopes>;
  // What the person learns of a token the run goes on without.
  notice: string | null;
};

type MemberScopesAnswer = {
  answer: BellResult<MemberScopes>;
  origin: ReadingToken['origin'];
  registryUrl: string;
  // The call that logs in at that registry.
  loginCall: string;
};

const decideWithoutScopes = (notice: string | null): MemberScopesDecision =>
{
  return { result: { success: true, value: noMemberScopes }, notice: notice };
};

// A refused login breaks no install of public packages. A read token is set for private packages alone, so its refusal
// is the answer.
const decideRefusedToken = (params: Omit<MemberScopesAnswer, 'answer'>): MemberScopesDecision =>
{
  switch (params.origin)
  {
    case 'read-token':
      return {
        result: {
          success: false,
          error: {
            code: 'unauthenticated',
            message: `The registry ${params.registryUrl} refused the read token of RATTLEBELL_READ_TOKEN.`,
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
        `The registry refused the stored login, so this run reads no private packages. Run \`${params.loginCall}\` to log in again.`,
      );
  }
};

// What the run takes from the answer of the registry to listMemberScopes.
export const decideMemberScopes = (params: MemberScopesAnswer): MemberScopesDecision =>
{
  if (params.answer.success)
  {
    return { result: params.answer, notice: null };
  }

  // A registry without the member routes holds no private package, and a ci token reads none.
  if (params.answer.error.code === 'not-found' || params.answer.error.code === 'token-kind-refused')
  {
    return decideWithoutScopes(null);
  }

  return params.answer.error.code === 'unauthenticated'
    ? decideRefusedToken(params)
    : { result: params.answer, notice: null };
};
