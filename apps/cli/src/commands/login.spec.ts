import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeRegistryAnswer } from '@rattlebell/contract/client.fixtures';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { FakeRegistrySpecContext } from '../testing/command-context.ts';
import type { FakeCredentials } from '../testing/credentials.ts';
import type { LoginResult } from './login.ts';

import { buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';

import {
  buildFakeRegistrySpecContext,
  countTerminalWrites,
  listSpecNoticeTexts,
  SPEC_REGISTRY_URL,
} from '../testing/command-context.ts';
import { buildFakeCredentials } from '../testing/credentials.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { loginCommand } from './login.ts';

const SECRET = 'bell_cli_secret_new';
const DEVICE_CODE = 'device-code-not-for-eyes';
const ENVIRONMENT_TOKEN = 'bell_ci_environment';
const READ_TOKEN = 'bell_read_environment';

const pendingError: BellError = {
  code: 'device-code-pending',
  message: 'The user code is not approved yet.',
  fix: 'Approve the user code on the website.',
};

const rateLimitedError: BellError = {
  code: 'rate-limited',
  message: 'The device code was polled too often.',
  fix: 'Poll less often.',
};

const internalError: BellError = {
  code: 'internal',
  message: 'The registry failed.',
  fix: 'Run the command again later.',
};

const answerDevice = (params: { expiresInSeconds: number; pollIntervalSeconds: number; }): FakeRegistryAnswer =>
{
  return buildJsonAnswer(200, {
    deviceCode: DEVICE_CODE,
    userCode: 'ABCD-1234',
    verificationUrl: 'https://r.test/device',
    expiresInSeconds: params.expiresInSeconds,
    pollIntervalSeconds: params.pollIntervalSeconds,
  });
};

const answerSecret = buildJsonAnswer(200, { secret: SECRET, expiresAt: '2027-01-01T00:00:00.000Z' });

const answerAccount = buildJsonAnswer(200, {
  githubLogin: 'ada',
  scopes: [{ scope: 'ada', kind: 'personal' }],
  createdAt: '2026-01-01T00:00:00.000Z',
});

type SpecRun = FakeRegistrySpecContext & {
  credentials: FakeCredentials;
};

const buildSpecRun = (env: Record<string, string>): SpecRun =>
{
  const credentials = buildFakeCredentials();
  const run = buildFakeRegistrySpecContext({
    env: env,
    token: env['RATTLEBELL_TOKEN'] ?? null,
    credentials: credentials.store,
    // bell login measures the lifetime of its device code on this clock, so fake timers have to move it.
    now: () =>
    {
      return new Date();
    },
  });

  return { context: run.context, reportedEvents: run.reportedEvents, credentials: credentials };
};

const startLogin = (run: SpecRun): Promise<BellResult<LoginResult>> =>
{
  return loginCommand.run({ options: {}, positionals: [] }, run.context);
};

const countPolls = (): number =>
{
  return fakeRegistry.requests.filter((request) =>
  {
    return request.path === '/api/v1/device/token';
  }).length;
};

const expectSecretsHidden = (run: SpecRun, outcome: BellResult<LoginResult>): void =>
{
  const shown = JSON.stringify({ events: run.reportedEvents, outcome: outcome });

  expect(shown).not.toContain(SECRET);
  expect(shown).not.toContain(DEVICE_CODE);
  expect(shown).not.toContain(ENVIRONMENT_TOKEN);
  expect(shown).not.toContain(READ_TOKEN);
};

beforeEach(() =>
{
  fakeRegistry.reset();
  vi.useFakeTimers();
});

afterEach(() =>
{
  vi.useRealTimers();
});

describe('loginCommand', () =>
{
  it('reports the device code, polls through pending answers, stores the token and names the login', async () =>
  {
    fakeRegistry.answerRoute('POST /api/v1/device', [answerDevice({ expiresInSeconds: 900, pollIntervalSeconds: 5 })]);
    fakeRegistry.answerRoute('POST /api/v1/device/token', [
      buildJsonAnswer(400, pendingError),
      buildJsonAnswer(400, pendingError),
      answerSecret,
    ]);
    fakeRegistry.answerRoute('GET /api/v1/account', [answerAccount]);
    const run = buildSpecRun({});

    const running = startLogin(run);
    await vi.advanceTimersByTimeAsync(15_000);
    const outcome = await running;

    expect(outcome).toEqual({ success: true, value: { registryUrl: SPEC_REGISTRY_URL, githubLogin: 'ada' } });
    expect(run.reportedEvents).toEqual([
      { kind: 'device-code', userCode: 'ABCD-1234', verificationUrl: 'https://r.test/device' },
      { kind: 'activity', label: 'Waiting for the approval of the code', progress: null },
    ]);
    expect(countPolls()).toBe(3);
    expect(run.credentials.tokens.get(SPEC_REGISTRY_URL)).toBe(SECRET);
    expect(fakeRegistry.requests.at(-1)).toEqual({
      method: 'GET',
      path: '/api/v1/account',
      authorization: `Bearer ${SECRET}`,
    });
    expectSecretsHidden(run, outcome);
  });

  it('passes on device-code-expired of the registry and stores nothing', async () =>
  {
    const expiredError: BellError = {
      code: 'device-code-expired',
      message: 'The device code expired.',
      fix: 'Run bell login again.',
    };
    fakeRegistry.answerRoute('POST /api/v1/device', [answerDevice({ expiresInSeconds: 900, pollIntervalSeconds: 5 })]);
    fakeRegistry.answerRoute('POST /api/v1/device/token', [
      buildJsonAnswer(400, pendingError),
      buildJsonAnswer(400, expiredError),
    ]);
    const run = buildSpecRun({});

    const running = startLogin(run);
    await vi.advanceTimersByTimeAsync(10_000);
    const outcome = await running;

    expect(outcome).toEqual({ success: false, error: expiredError });
    expect(run.credentials.calls).toEqual([]);
    expectSecretsHidden(run, outcome);
  });

  it('stops with device-code-expired of its own once the lifetime of the user code ran out', async () =>
  {
    fakeRegistry.answerRoute('POST /api/v1/device', [answerDevice({ expiresInSeconds: 10, pollIntervalSeconds: 5 })]);
    fakeRegistry.answerRoute('POST /api/v1/device/token', [buildJsonAnswer(400, pendingError)]);
    const run = buildSpecRun({});

    const running = startLogin(run);
    await vi.advanceTimersByTimeAsync(10_000);
    const outcome = await running;

    expect(outcome).toMatchObject({ success: false, error: { code: 'device-code-expired' } });
    expect(outcome.success ? null : outcome.error.message).toContain('ABCD-1234');
    expect(outcome.success ? null : outcome.error.message).toContain('10 seconds');
    expect(outcome.success ? null : outcome.error.fix).toContain('bell login');
    expect(outcome.success ? null : outcome.error.fix).toContain('https://r.test/device');
    expect(countPolls()).toBe(2);
    expect(run.credentials.calls).toEqual([]);
    expectSecretsHidden(run, outcome);
  });

  it('waits one interval longer after a rate-limited answer', async () =>
  {
    fakeRegistry.answerRoute('POST /api/v1/device', [answerDevice({ expiresInSeconds: 900, pollIntervalSeconds: 5 })]);
    fakeRegistry.answerRoute('POST /api/v1/device/token', [buildJsonAnswer(429, rateLimitedError), answerSecret]);
    fakeRegistry.answerRoute('GET /api/v1/account', [answerAccount]);
    const run = buildSpecRun({});

    const running = startLogin(run);
    await vi.advanceTimersByTimeAsync(5_000);

    expect(countPolls()).toBe(1);

    await vi.advanceTimersByTimeAsync(5_000);

    expect(countPolls()).toBe(1);

    await vi.advanceTimersByTimeAsync(5_000);

    expect(countPolls()).toBe(2);

    const outcome = await running;

    expect(outcome).toEqual({ success: true, value: { registryUrl: SPEC_REGISTRY_URL, githubLogin: 'ada' } });
    expectSecretsHidden(run, outcome);
  });

  it('notes that RATTLEBELL_TOKEN stands before the stored token, and still stores it', async () =>
  {
    fakeRegistry.answerRoute('POST /api/v1/device', [answerDevice({ expiresInSeconds: 900, pollIntervalSeconds: 5 })]);
    fakeRegistry.answerRoute('POST /api/v1/device/token', [answerSecret]);
    fakeRegistry.answerRoute('GET /api/v1/account', [answerAccount]);
    const run = buildSpecRun({ RATTLEBELL_TOKEN: ENVIRONMENT_TOKEN });

    const running = startLogin(run);
    await vi.advanceTimersByTimeAsync(5_000);
    const outcome = await running;

    expect(outcome.success).toBe(true);
    expect(run.reportedEvents[0]?.kind).toBe('notice');
    expect(listSpecNoticeTexts(run.reportedEvents).join('\n')).toContain('RATTLEBELL_TOKEN');
    expect(run.credentials.tokens.get(SPEC_REGISTRY_URL)).toBe(SECRET);
    expectSecretsHidden(run, outcome);
  });

  it.each([
    { title: 'alone', env: { RATTLEBELL_READ_TOKEN: READ_TOKEN }, noticeCount: 1 },
    {
      title: 'beside the notice of RATTLEBELL_TOKEN',
      env: { RATTLEBELL_TOKEN: ENVIRONMENT_TOKEN, RATTLEBELL_READ_TOKEN: READ_TOKEN },
      noticeCount: 2,
    },
    { title: 'never for an empty value', env: { RATTLEBELL_READ_TOKEN: '' }, noticeCount: 0 },
  ])('notes that RATTLEBELL_READ_TOKEN reads private packages before the login, $title', async (example) =>
  {
    fakeRegistry.answerRoute('POST /api/v1/device', [answerDevice({ expiresInSeconds: 900, pollIntervalSeconds: 5 })]);
    fakeRegistry.answerRoute('POST /api/v1/device/token', [answerSecret]);
    fakeRegistry.answerRoute('GET /api/v1/account', [answerAccount]);
    const run = buildSpecRun(example.env);

    const running = startLogin(run);
    await vi.advanceTimersByTimeAsync(5_000);
    const outcome = await running;
    const noticeTexts = listSpecNoticeTexts(run.reportedEvents);

    expect(outcome.success).toBe(true);
    expect(noticeTexts).toHaveLength(example.noticeCount);
    expect(noticeTexts.some((text) => text.startsWith('RATTLEBELL_READ_TOKEN is set'))).toBe(example.noticeCount > 0);
    expectSecretsHidden(run, outcome);
  });

  it('keeps the stored token, notes it and passes the error on when the account cannot be read', async () =>
  {
    fakeRegistry.answerRoute('POST /api/v1/device', [answerDevice({ expiresInSeconds: 900, pollIntervalSeconds: 5 })]);
    fakeRegistry.answerRoute('POST /api/v1/device/token', [answerSecret]);
    fakeRegistry.answerRoute('GET /api/v1/account', [buildJsonAnswer(500, internalError)]);
    const run = buildSpecRun({});

    const running = startLogin(run);
    await vi.advanceTimersByTimeAsync(5_000);
    const outcome = await running;

    expect(outcome).toEqual({ success: false, error: internalError });
    expect(run.credentials.tokens.get(SPEC_REGISTRY_URL)).toBe(SECRET);
    expect(run.reportedEvents.at(-1)?.kind).toBe('notice');
    expect(listSpecNoticeTexts(run.reportedEvents).join('\n')).toContain(SPEC_REGISTRY_URL);
    expectSecretsHidden(run, outcome);
  });

  it('names the login and the registry in both forms', () =>
  {
    expect(drawSpecResult(loginCommand, { registryUrl: SPEC_REGISTRY_URL, githubLogin: 'ada' })).toEqual({
      person: `
  ✓ Logged in as ada
    ${SPEC_REGISTRY_URL}
`,
      plain: `Logged in as ada
  ${SPEC_REGISTRY_URL}
`,
    });
  });

  it('writes nothing to the terminal, also when it reports notices', async () =>
  {
    fakeRegistry.answerRoute('POST /api/v1/device', [answerDevice({ expiresInSeconds: 900, pollIntervalSeconds: 5 })]);
    fakeRegistry.answerRoute('POST /api/v1/device/token', [answerSecret]);
    fakeRegistry.answerRoute('GET /api/v1/account', [buildJsonAnswer(500, internalError)]);
    const run = buildSpecRun({ RATTLEBELL_TOKEN: ENVIRONMENT_TOKEN });

    const writes = await countTerminalWrites(async () =>
    {
      const running = startLogin(run);
      await vi.advanceTimersByTimeAsync(5_000);

      return running;
    });

    expect(writes).toBe(0);
    expect(listSpecNoticeTexts(run.reportedEvents)).toHaveLength(2);
  });
});
