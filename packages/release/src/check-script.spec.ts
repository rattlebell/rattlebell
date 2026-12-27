import { afterEach, describe, expect, it, vi } from 'vitest';

import { readScriptArgument, reportScriptFailures } from './check-script.ts';

const SPEC_SCRIPT_PATH = 'apps/spec/release/check-commit.ts';

describe('readScriptArgument', () =>
{
  const previousArgv = process.argv;

  afterEach(() =>
  {
    process.argv = previousArgv;
  });

  it('reads the one argument the script is run with', () =>
  {
    process.argv = ['node', SPEC_SCRIPT_PATH, 'origin/main'];

    expect(readScriptArgument(SPEC_SCRIPT_PATH, 'commit')).toBe('origin/main');
  });

  it.each<{ name: string; args: string[]; }>([
    { name: 'no argument', args: [] },
    { name: 'more than one argument', args: ['origin/main', 'HEAD'] },
  ])('refuses $name and names the usage of the script', (testCase) =>
  {
    process.argv = ['node', SPEC_SCRIPT_PATH, ...testCase.args];

    expect(() => readScriptArgument(SPEC_SCRIPT_PATH, 'commit'))
      .toThrow('Run it as node apps/spec/release/check-commit.ts <commit>.');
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
