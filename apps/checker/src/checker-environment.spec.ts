import { describe, expect, it } from 'vitest';

import { parseCheckerEnvironment } from './checker-environment.ts';

const validEnv: Record<string, string> = {
  PLATFORM_CHECK_RUN_ID: 'run-7f3a',
  PLATFORM_CHECK_NAME: 'acme__parser',
  PLATFORM_CHECK_VERSION: '1.4.0',
  PLATFORM_CHECK_RATTLE: 'c'.repeat(40),
  PLATFORM_CHECK_TIMEOUT_SECONDS: '3600',
  PLATFORM_CHECK_REGISTRY_URL: 'https://registry.example.com',
  PLATFORM_CHECK_REGISTRY_BUCKET_NAME: 'registry-objects',
  PLATFORM_CHECK_RESULTS_BUCKET_NAME: 'platform-check-results',
  PLATFORM_CHECK_RESULT_FOLDER: 'runs/2026-12-21',
  AWS_REGION: 'eu-central-1',
};

describe('parseCheckerEnvironment', () =>
{
  it('parses a valid env, and ignores every other variable', () =>
  {
    expect(parseCheckerEnvironment({ ...validEnv, HOME: '/root', AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: '/v2/x' }))
      .toEqual({
        success: true,
        value: {
          runId: 'run-7f3a',
          name: 'acme__parser',
          version: '1.4.0',
          rattle: 'c'.repeat(40),
          target: 'x86_64-linux',
          timeoutSeconds: 3600,
          registryUrl: 'https://registry.example.com',
          registryBucketName: 'registry-objects',
          resultsBucketName: 'platform-check-results',
          resultFolder: 'runs/2026-12-21',
          awsRegion: 'eu-central-1',
        },
      });
  });

  it.each(Object.keys(validEnv))('names %s when it is missing', (variableName) =>
  {
    const env: Record<string, string | undefined> = { ...validEnv, [variableName]: undefined };

    expect(parseCheckerEnvironment(env)).toEqual({ success: false, variableNames: [variableName] });
  });

  it.each([
    { variableName: 'PLATFORM_CHECK_RUN_ID', value: '' },
    { variableName: 'PLATFORM_CHECK_RUN_ID', value: 'r'.repeat(257) },
    { variableName: 'PLATFORM_CHECK_NAME', value: 'Acme Parser' },
    { variableName: 'PLATFORM_CHECK_VERSION', value: 'v1.4.0' },
    { variableName: 'PLATFORM_CHECK_RATTLE', value: 'main' },
    { variableName: 'PLATFORM_CHECK_TARGET', value: 'aarch64-linux' },
    { variableName: 'PLATFORM_CHECK_TARGET', value: '' },
    { variableName: 'PLATFORM_CHECK_TIMEOUT_SECONDS', value: '0' },
    { variableName: 'PLATFORM_CHECK_TIMEOUT_SECONDS', value: '-5' },
    { variableName: 'PLATFORM_CHECK_TIMEOUT_SECONDS', value: '12.5' },
    { variableName: 'PLATFORM_CHECK_TIMEOUT_SECONDS', value: '0600' },
    { variableName: 'PLATFORM_CHECK_TIMEOUT_SECONDS', value: '2147484' },
    { variableName: 'PLATFORM_CHECK_REGISTRY_URL', value: 'http://registry.example.com' },
    { variableName: 'PLATFORM_CHECK_REGISTRY_URL', value: 'https://registry.example.com/' },
    { variableName: 'PLATFORM_CHECK_REGISTRY_URL', value: 'https://registry.example.com/api' },
    { variableName: 'PLATFORM_CHECK_REGISTRY_URL', value: 'registry.example.com' },
    { variableName: 'PLATFORM_CHECK_REGISTRY_BUCKET_NAME', value: 'Registry_Objects' },
    { variableName: 'PLATFORM_CHECK_RESULTS_BUCKET_NAME', value: 'ab' },
    { variableName: 'PLATFORM_CHECK_RESULT_FOLDER', value: '/runs' },
    { variableName: 'PLATFORM_CHECK_RESULT_FOLDER', value: 'runs//today' },
    { variableName: 'AWS_REGION', value: 'Frankfurt' },
  ])('names $variableName for the malformed value "$value"', (testCase) =>
  {
    expect(parseCheckerEnvironment({ ...validEnv, [testCase.variableName]: testCase.value })).toEqual({
      success: false,
      variableNames: [testCase.variableName],
    });
  });

  it('reads the target the registry names', () =>
  {
    expect(parseCheckerEnvironment({ ...validEnv, PLATFORM_CHECK_TARGET: 'x86_64-linux' }))
      .toEqual(parseCheckerEnvironment(validEnv));
  });

  it('takes the longest timeout a timer of node holds', () =>
  {
    expect(parseCheckerEnvironment({ ...validEnv, PLATFORM_CHECK_TIMEOUT_SECONDS: '2147483' })).toMatchObject({
      success: true,
      value: { timeoutSeconds: 2_147_483 },
    });
  });
});
