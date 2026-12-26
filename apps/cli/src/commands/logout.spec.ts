import { beforeEach, describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { FakeRegistrySpecContext } from '../testing/command-context.ts';
import type { FakeCredentials } from '../testing/credentials.ts';
import type { LogoutResult } from './logout.ts';

import { buildJsonAnswer, fakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';

import { buildFakeRegistrySpecContext, countTerminalWrites, SPEC_REGISTRY_URL } from '../testing/command-context.ts';
import { buildFakeCredentials } from '../testing/credentials.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { logoutCommand } from './logout.ts';

const STORED_TOKEN = 'bell_cli_stored';
const ENVIRONMENT_TOKEN = 'bell_ci_environment';
const REVOKE_ROUTE = 'POST /api/v1/tokens/current/revoke';

const unauthenticatedError: BellError = {
  code: 'unauthenticated',
  message: 'The token is not valid.',
  fix: 'Run bell login.',
};

type SpecRun = FakeRegistrySpecContext & {
  credentials: FakeCredentials;
};

const buildSpecRun = (params: {
  env: Record<string, string>;
  storedToken: string | null;
}): SpecRun =>
{
  const storedTokens = params.storedToken === null ? {} : { [SPEC_REGISTRY_URL]: params.storedToken };
  const credentials = buildFakeCredentials(storedTokens);
  const run = buildFakeRegistrySpecContext({
    env: params.env,
    token: params.env['RATTLEBELL_TOKEN'] ?? params.storedToken,
    credentials: credentials.store,
  });

  return { context: run.context, reportedEvents: run.reportedEvents, credentials: credentials };
};

const runLogout = (run: SpecRun): Promise<BellResult<LogoutResult>> =>
{
  return logoutCommand.run({ options: {}, positionals: [] }, run.context);
};

const expectSecretsHidden = (run: SpecRun, outcome: BellResult<LogoutResult>): void =>
{
  const shown = JSON.stringify({ events: run.reportedEvents, outcome: outcome });

  expect(shown).not.toContain(STORED_TOKEN);
  expect(shown).not.toContain(ENVIRONMENT_TOKEN);
};

beforeEach(() =>
{
  fakeRegistry.reset();
});

describe('logoutCommand', () =>
{
  it('revokes the stored token, not the one of RATTLEBELL_TOKEN, and deletes it', async () =>
  {
    fakeRegistry.answerRoute(REVOKE_ROUTE, [buildJsonAnswer(200, { revoked: true })]);
    const run = buildSpecRun({ env: { RATTLEBELL_TOKEN: ENVIRONMENT_TOKEN }, storedToken: STORED_TOKEN });

    expect(run.context.token).toBe(ENVIRONMENT_TOKEN);

    const outcome = await runLogout(run);

    expect(outcome).toEqual({ success: true, value: { registryUrl: SPEC_REGISTRY_URL, hadToken: true } });
    expect(fakeRegistry.requests).toEqual([
      { method: 'POST', path: '/api/v1/tokens/current/revoke', authorization: `Bearer ${STORED_TOKEN}` },
    ]);
    expect(run.credentials.tokens.has(SPEC_REGISTRY_URL)).toBe(false);
    expect(run.reportedEvents).toEqual([]);
    expectSecretsHidden(run, outcome);
  });

  it('sends no request and answers hadToken false when no token is stored', async () =>
  {
    const run = buildSpecRun({ env: {}, storedToken: null });

    const outcome = await runLogout(run);

    expect(outcome).toEqual({ success: true, value: { registryUrl: SPEC_REGISTRY_URL, hadToken: false } });
    expect(fakeRegistry.requests).toEqual([]);
    expect(run.credentials.calls).toEqual([`load ${SPEC_REGISTRY_URL}`]);
    expect(run.reportedEvents).toEqual([]);
    expectSecretsHidden(run, outcome);
  });

  it('deletes the token and notes that it may stay valid when the registry is unreachable', async () =>
  {
    fakeRegistry.answerRoute(REVOKE_ROUTE, [UNREACHABLE_ANSWER]);
    const run = buildSpecRun({ env: {}, storedToken: STORED_TOKEN });

    const outcome = await runLogout(run);

    expect(outcome).toEqual({ success: true, value: { registryUrl: SPEC_REGISTRY_URL, hadToken: true } });
    expect(run.credentials.tokens.has(SPEC_REGISTRY_URL)).toBe(false);
    expect(run.reportedEvents).toHaveLength(1);
    expect(run.reportedEvents[0]?.kind).toBe('notice');
    expect(JSON.stringify(run.reportedEvents[0])).toContain('registry-unreachable');
    expect(JSON.stringify(run.reportedEvents[0])).toContain(SPEC_REGISTRY_URL);
    expectSecretsHidden(run, outcome);
  });

  it('deletes the token without a notice when the registry no longer knows it', async () =>
  {
    fakeRegistry.answerRoute(REVOKE_ROUTE, [buildJsonAnswer(401, unauthenticatedError)]);
    const run = buildSpecRun({ env: {}, storedToken: STORED_TOKEN });

    const outcome = await runLogout(run);

    expect(outcome).toEqual({ success: true, value: { registryUrl: SPEC_REGISTRY_URL, hadToken: true } });
    expect(run.credentials.tokens.has(SPEC_REGISTRY_URL)).toBe(false);
    expect(run.reportedEvents).toEqual([]);
    expectSecretsHidden(run, outcome);
  });

  it.each([
    { hadToken: true, title: 'Logged out' },
    { hadToken: false, title: 'No token was stored' },
  ])('says "$title" in both forms', ({ hadToken, title }) =>
  {
    expect(drawSpecResult(logoutCommand, { registryUrl: SPEC_REGISTRY_URL, hadToken: hadToken })).toEqual({
      person: `
  ✓ ${title}
    ${SPEC_REGISTRY_URL}
`,
      plain: `${title}
  ${SPEC_REGISTRY_URL}
`,
    });
  });

  it('writes nothing to the terminal, also when it reports a notice', async () =>
  {
    fakeRegistry.answerRoute(REVOKE_ROUTE, [UNREACHABLE_ANSWER]);
    const run = buildSpecRun({ env: {}, storedToken: STORED_TOKEN });

    const writes = await countTerminalWrites(() =>
    {
      return runLogout(run);
    });

    expect(writes).toBe(0);
    expect(run.reportedEvents).toHaveLength(1);
  });
});
