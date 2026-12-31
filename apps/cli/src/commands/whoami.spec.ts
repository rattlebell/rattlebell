import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { FakeRegistrySpecContext } from '../testing/command-context.ts';
import type { WhoamiResult } from './whoami.ts';

import { buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';

import { getSpecValue } from '../testing/bell-result.ts';
import {
  buildFakeRegistrySpecContext,
  countTerminalWrites,
  SPEC_LOGIN_CALL,
  SPEC_REGISTRY_URL,
} from '../testing/command-context.ts';
import { buildFakeCredentials } from '../testing/credentials.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { whoamiCommand } from './whoami.ts';

const TOKEN = 'bell_cli_in_use';
const ACCOUNT_ROUTE = 'GET /api/v1/account';

const account = {
  githubLogin: 'ada',
  scopes: [{ scope: 'ada', kind: 'personal' }],
  createdAt: '2026-01-01T00:00:00.000Z',
};

const unauthenticatedError: BellError = {
  code: 'unauthenticated',
  message: 'The token is not valid.',
  fix: 'Run bell login.',
};

// whoami reads no stored token itself, since main.ts has put it into the context, so each case ends with an empty log of the store.
const buildSpecRun = (token: string | null): FakeRegistrySpecContext =>
{
  const credentials = buildFakeCredentials();

  onTestFinished(() =>
  {
    expect(credentials.calls).toEqual([]);
  });

  return buildFakeRegistrySpecContext({ env: {}, token: token, credentials: credentials.store });
};

const runWhoami = (run: FakeRegistrySpecContext): Promise<BellResult<WhoamiResult>> =>
{
  return whoamiCommand.run({ options: {}, positionals: [] }, run.context);
};

const expectTokenHidden = (run: FakeRegistrySpecContext, outcome: BellResult<WhoamiResult>): void =>
{
  expect(JSON.stringify({ events: run.reportedEvents, outcome: outcome })).not.toContain(TOKEN);
};

beforeEach(() =>
{
  fakeRegistry.reset();
});

describe('whoamiCommand', () =>
{
  it('answers the account of the token in use', async () =>
  {
    fakeRegistry.answerRoute(ACCOUNT_ROUTE, [buildJsonAnswer(200, account)]);
    const run = buildSpecRun(TOKEN);

    const outcome = await runWhoami(run);

    expect(outcome).toEqual({ success: true, value: { registryUrl: SPEC_REGISTRY_URL, account: account } });
    expect(fakeRegistry.requests).toEqual([
      { method: 'GET', path: '/api/v1/account', authorization: `Bearer ${TOKEN}` },
    ]);
    expect(run.reportedEvents).toEqual([]);
    expectTokenHidden(run, outcome);
    expect(drawSpecResult(whoamiCommand, getSpecValue(outcome))).toEqual({
      person: `
  ✓ ada
    ${SPEC_REGISTRY_URL}
    Scopes: ada (personal)
`,
      plain: `ada
  ${SPEC_REGISTRY_URL}
  Scopes: ada (personal)
`,
    });
  });

  it('passes unauthenticated of the registry on as it came', async () =>
  {
    fakeRegistry.answerRoute(ACCOUNT_ROUTE, [buildJsonAnswer(401, unauthenticatedError)]);
    const run = buildSpecRun(TOKEN);

    const outcome = await runWhoami(run);

    expect(outcome).toEqual({ success: false, error: unauthenticatedError });
    expectTokenHidden(run, outcome);
  });

  it('answers not-logged-in without a request when no token is in use', async () =>
  {
    const run = buildSpecRun(null);

    const outcome = await runWhoami(run);

    expect(outcome).toMatchObject({ success: false, error: { code: 'not-logged-in' } });
    expect(outcome.success ? null : outcome.error.message).toContain(SPEC_REGISTRY_URL);
    expect(outcome.success ? null : outcome.error.fix).toContain(`Run \`${SPEC_LOGIN_CALL}\`, or set`);
    expect(outcome.success ? null : outcome.error.fix).toContain('RATTLEBELL_TOKEN');
    expect(fakeRegistry.requests).toEqual([]);
    expectTokenHidden(run, outcome);
  });

  it('writes nothing to the terminal', async () =>
  {
    fakeRegistry.answerRoute(ACCOUNT_ROUTE, [buildJsonAnswer(200, account)]);
    const run = buildSpecRun(TOKEN);

    const writes = await countTerminalWrites(() =>
    {
      return runWhoami(run);
    });

    expect(writes).toBe(0);
  });
});
