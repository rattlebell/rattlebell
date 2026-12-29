import { afterEach, describe, expect, it, vi } from 'vitest';

import { readScriptArguments, reportScriptFailures } from './check-script.ts';

const SPEC_SCRIPT_PATH = 'apps/spec/release/check-commit.ts';

describe('readScriptArguments', () =>
{
  const previousArgv = process.argv;

  afterEach(() =>
  {
    process.argv = previousArgv;
  });

  it('reads the arguments the script is run with, one for each name', () =>
  {
    process.argv = ['node', SPEC_SCRIPT_PATH, 'origin/main', 'HEAD'];

    expect(readScriptArguments(SPEC_SCRIPT_PATH, ['base', 'head commit'])).toEqual(['origin/main', 'HEAD']);
  });

  it.each<{ name: string; args: string[]; }>([
    { name: 'no argument', args: [] },
    { name: 'fewer arguments than names', args: ['origin/main'] },
    { name: 'more arguments than names', args: ['origin/main', 'HEAD', 'HEAD~1'] },
  ])('refuses $name and names the usage of the script', (testCase) =>
  {
    process.argv = ['node', SPEC_SCRIPT_PATH, ...testCase.args];

    expect(() => readScriptArguments(SPEC_SCRIPT_PATH, ['base', 'head commit']))
      .toThrow('Run it as node apps/spec/release/check-commit.ts <base> <head commit>.');
  });
});

describe('reportScriptFailures', () =>
{
  const previousExitCode = process.exitCode;

  afterEach(() =>
  {
    process.exitCode = previousExitCode;
    vi.restoreAllMocks();
  });

  it('prints each failure as an error annotation and exits with 1', () =>
  {
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    reportScriptFailures(['The first file is missing.', 'The second file is empty.']);

    expect(consoleLog.mock.calls).toEqual([
      ['::error::The first file is missing.'],
      ['::error::The second file is empty.'],
    ]);
    expect(process.exitCode).toBe(1);
  });
});
