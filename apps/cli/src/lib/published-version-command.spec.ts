import { describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { PackageVersionArgument } from './package-arguments.ts';

import { buildSpecCommandContextFromFetch, SPEC_REGISTRY_URL } from '../testing/command-context.ts';
import { runPublishedVersionCommand } from './published-version-command.ts';
import { createPackageStore } from './store.ts';

const USAGE = 'bell unpublish <name>@<version>';

const fetchNothing = (): Promise<Response> =>
{
  throw new Error('runPublishedVersionCommand sends no request of its own.');
};

const runSpecCommand = async (params: {
  positionals: string[];
  token: string | null;
  answer: BellResult<string>;
}): Promise<{ result: BellResult<string>; calls: PackageVersionArgument[]; }> =>
{
  const calls: PackageVersionArgument[] = [];
  const context = buildSpecCommandContextFromFetch({
    cwd: '/project',
    env: {},
    fetch: fetchNothing,
    store: createPackageStore('/nowhere/store'),
    token: params.token,
    report: () =>
    {
      throw new Error('runPublishedVersionCommand reports no event.');
    },
  });

  const result = await runPublishedVersionCommand({
    positionals: params.positionals,
    usage: USAGE,
    formatCommandLine: (argument) =>
    {
      return `bell unpublish ${argument.name}@${argument.version}`;
    },
    context: context,
    callRegistry: (argument) =>
    {
      calls.push(argument);

      return Promise.resolve(params.answer);
    },
  });

  return { result: result, calls: calls };
};

describe('runPublishedVersionCommand', () =>
{
  it('calls the registry with the parsed name and version and answers its answer', async () =>
  {
    const run = await runSpecCommand({
      positionals: ['@Acme/File_Path@1.0.0'],
      token: 'bell_cli_secret',
      answer: { success: true, value: 'answered' },
    });

    expect(run.result).toEqual({ success: true, value: 'answered' });
    expect(run.calls).toEqual([{ name: 'acme__file_path', version: '1.0.0' }]);
  });

  it('passes an error of the registry on', async () =>
  {
    const error: BellError = { code: 'not-found', message: 'No version 1.0.0.', fix: 'Check the version.' };
    const run = await runSpecCommand({
      positionals: ['acme__file_path@1.0.0'],
      token: 'bell_cli_secret',
      answer: { success: false, error: error },
    });

    expect(run.result).toEqual({ success: false, error: error });
  });

  it('refuses an argument error before the login, and calls no route', async () =>
  {
    const run = await runSpecCommand({
      positionals: ['acme__file_path'],
      token: null,
      answer: { success: true, value: 'answered' },
    });

    expect(run.result).toMatchObject({ success: false, error: { code: 'invalid-request' } });
    expect(run.calls).toEqual([]);
  });

  it('refuses a missing token as not-logged-in naming the command line to run again, and calls no route', async () =>
  {
    const run = await runSpecCommand({
      positionals: ['acme__file_path@1.0.0'],
      token: null,
      answer: { success: true, value: 'answered' },
    });

    expect(run.result).toEqual({
      success: false,
      error: {
        code: 'not-logged-in',
        message: `No token is available for the registry ${SPEC_REGISTRY_URL}.`,
        fix:
          `Run \`bell login --registry ${SPEC_REGISTRY_URL}\`, or set RATTLEBELL_TOKEN to a token of kind cli, then run \`bell unpublish acme__file_path@1.0.0\` again.`,
      },
    });
    expect(run.calls).toEqual([]);
  });
});
