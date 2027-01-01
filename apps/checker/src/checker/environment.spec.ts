import { buildSpecFoundationCompiler } from '@rattlebell/contract/compilers.fixtures';
import { specIntegrities } from '@rattlebell/contract/listed-toolchains.fixtures';
import { describe, expect, it } from 'vitest';

import { checkerEnvironmentVariables } from '../checked-packages.fixtures.ts';
import { parseCheckerEnvironment } from './environment.ts';

describe('parseCheckerEnvironment', () =>
{
  it('parses a valid env, and ignores every other variable', () =>
  {
    const environment = parseCheckerEnvironment({
      ...checkerEnvironmentVariables,
      HOME: '/root',
      AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: '/v2/x',
    });

    expect(environment).toEqual({
      success: true,
      value: {
        runId: 'run-7f3a',
        name: 'acme__parser',
        version: '1.4.0',
        compiler: buildSpecFoundationCompiler(),
        timeoutSeconds: 3600,
        registryUrl: 'https://registry.example.com',
        registryBucketName: 'registry-objects',
        resultsBucketName: 'platform-check-results',
        resultFolder: 'runs/2026-12-21',
        awsRegion: 'eu-central-1',
        memberAccess: null,
        savesArtifacts: false,
        assignment: null,
      },
    });
  });

  const assignmentVariables = {
    PLATFORM_CHECK_ASSIGNMENT_URL: 'https://files.example.com/a%2Fb/assignment.json?signature=made-up%3D&expires=300',
    PLATFORM_CHECK_ASSIGNMENT_INTEGRITY: specIntegrities.compilerIntegrity,
  };

  it('takes the signed address of an assignment as it stands, with the integrity of its bytes', () =>
  {
    expect(parseCheckerEnvironment({ ...checkerEnvironmentVariables, ...assignmentVariables })).toMatchObject({
      success: true,
      value: {
        assignment: {
          url: assignmentVariables.PLATFORM_CHECK_ASSIGNMENT_URL,
          integrity: assignmentVariables.PLATFORM_CHECK_ASSIGNMENT_INTEGRITY,
        },
      },
    });
  });

  it.each(Object.keys(assignmentVariables))('names %s where it is missing beside the other one', (variableName) =>
  {
    const env: Record<string, string | undefined> = {
      ...checkerEnvironmentVariables,
      ...assignmentVariables,
      [variableName]: undefined,
    };

    expect(parseCheckerEnvironment(env)).toEqual({ success: false, variableNames: [variableName] });
  });

  it('asks for the artifacts of the proof by true', () =>
  {
    const env = { ...checkerEnvironmentVariables, PLATFORM_CHECK_SAVE_ARTIFACTS: 'true' };

    expect(parseCheckerEnvironment(env)).toMatchObject({ success: true, value: { savesArtifacts: true } });
  });

  it.each(['made-up-read-token', 'Made.Up_~+/Token9=='])('takes the read token %s for the scope of the name', (token) =>
  {
    const env = { ...checkerEnvironmentVariables, PLATFORM_CHECK_READ_TOKEN: token };

    expect(parseCheckerEnvironment(env)).toMatchObject({
      success: true,
      value: { memberAccess: { scope: 'acme', readToken: token } },
    });
  });

  it('names the read token beside a name without a scope', () =>
  {
    const env = {
      ...checkerEnvironmentVariables,
      PLATFORM_CHECK_NAME: 'core_text',
      PLATFORM_CHECK_READ_TOKEN: 'made-up-read-token',
    };

    expect(parseCheckerEnvironment(env)).toEqual({ success: false, variableNames: ['PLATFORM_CHECK_READ_TOKEN'] });
  });

  it.each(Object.keys(checkerEnvironmentVariables))('names %s when it is missing', (variableName) =>
  {
    const env: Record<string, string | undefined> = { ...checkerEnvironmentVariables, [variableName]: undefined };

    expect(parseCheckerEnvironment(env)).toEqual({ success: false, variableNames: [variableName] });
  });

  it.each([
    { variableName: 'PLATFORM_CHECK_RUN_ID', value: '' },
    { variableName: 'PLATFORM_CHECK_RUN_ID', value: 'r'.repeat(257) },
    { variableName: 'PLATFORM_CHECK_NAME', value: 'Acme Parser' },
    { variableName: 'PLATFORM_CHECK_VERSION', value: 'v1.4.0' },
    { variableName: 'PLATFORM_CHECK_COMPILER', value: 'rattle-foundation@0.1.0-preview.3' },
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
    { variableName: 'PLATFORM_CHECK_READ_TOKEN', value: '' },
    { variableName: 'PLATFORM_CHECK_READ_TOKEN', value: 'made up' },
    { variableName: 'PLATFORM_CHECK_READ_TOKEN', value: 'made-up\n' },
    { variableName: 'PLATFORM_CHECK_READ_TOKEN', value: '=made-up' },
    { variableName: 'PLATFORM_CHECK_SAVE_ARTIFACTS', value: '' },
    { variableName: 'PLATFORM_CHECK_SAVE_ARTIFACTS', value: 'false' },
    { variableName: 'PLATFORM_CHECK_SAVE_ARTIFACTS', value: 'TRUE' },
    { variableName: 'PLATFORM_CHECK_SAVE_ARTIFACTS', value: '1' },
    { variableName: 'PLATFORM_CHECK_ASSIGNMENT_URL', value: '' },
    { variableName: 'PLATFORM_CHECK_ASSIGNMENT_URL', value: 'http://files.example.com/assignment.json' },
    { variableName: 'PLATFORM_CHECK_ASSIGNMENT_URL', value: 'files.example.com/assignment.json' },
    { variableName: 'PLATFORM_CHECK_ASSIGNMENT_URL', value: 'file:///etc/passwd' },
    { variableName: 'PLATFORM_CHECK_ASSIGNMENT_INTEGRITY', value: '' },
    { variableName: 'PLATFORM_CHECK_ASSIGNMENT_INTEGRITY', value: 'sha256-made-up' },
  ])('names $variableName for the malformed value "$value"', (testCase) =>
  {
    const env = { ...checkerEnvironmentVariables, [testCase.variableName]: testCase.value };

    expect(parseCheckerEnvironment(env)).toEqual({ success: false, variableNames: [testCase.variableName] });
  });

  it('takes an http origin of a registry on this machine', () =>
  {
    const env = { ...checkerEnvironmentVariables, PLATFORM_CHECK_REGISTRY_URL: 'http://127.0.0.1:8787' };

    expect(parseCheckerEnvironment(env)).toMatchObject({
      success: true,
      value: { registryUrl: 'http://127.0.0.1:8787' },
    });
  });

  it('takes the longest timeout a timer of node holds', () =>
  {
    const env = { ...checkerEnvironmentVariables, PLATFORM_CHECK_TIMEOUT_SECONDS: '2147483' };

    expect(parseCheckerEnvironment(env)).toMatchObject({ success: true, value: { timeoutSeconds: 2_147_483 } });
  });
});
