import { describe, expect, it } from 'vitest';

import { findBazelVersionFault } from './bazel-version.ts';

const REQUIRED_VERSION_TEXT = '9.3.1\n';
const SPEC_MISMATCH_FIX = 'Get Bazel 9.3.1, then run `bell check` again.';

const findSpecVersionFault = (versionOutput: string): ReturnType<typeof findBazelVersionFault> =>
{
  return findBazelVersionFault({
    requiredVersionText: REQUIRED_VERSION_TEXT,
    versionOutput: versionOutput,
    mismatchFix: SPEC_MISMATCH_FIX,
  });
};

describe('findBazelVersionFault', () =>
{
  it.each<{ title: string; versionOutput: string; }>([
    { title: 'the version line alone', versionOutput: 'bazel 9.3.1\n' },
    { title: 'lines of a wrapper before the version line', versionOutput: 'Downloading Bazel 9.3.1…\nbazel 9.3.1\n' },
    { title: 'line ends of Windows', versionOutput: 'bazel 9.3.1\r\n' },
  ])('passes the required version for $title', (testCase) =>
  {
    expect(findSpecVersionFault(testCase.versionOutput)).toBeNull();
  });

  it('names both versions for another version of Bazel, with the fix of the caller', () =>
  {
    expect(findSpecVersionFault('bazel 9.2.0\n')).toEqual({
      code: 'bazel-version-mismatch',
      message: '`bazel --version` printed Bazel 9.2.0; the Rattle tree needs Bazel 9.3.1.',
      fix: SPEC_MISMATCH_FIX,
    });
  });

  it('reads the last version line', () =>
  {
    const fault = findSpecVersionFault('bazel 9.3.1\nbazel no_version\n');

    expect(fault?.message).toBe('`bazel --version` printed Bazel no_version; the Rattle tree needs Bazel 9.3.1.');
  });

  it('names the first line of an output without a version line', () =>
  {
    const fault = findSpecVersionFault('command not understood: --version\nusage: bazel <command>\n');

    expect(fault?.code).toBe('bazel-version-mismatch');
    expect(fault?.fix).toBe(SPEC_MISMATCH_FIX);
    expect(fault?.message).toBe(
      '`bazel --version` printed no version line: command not understood: --version; the Rattle tree needs Bazel 9.3.1.',
    );
  });

  it('quotes at most 200 characters of a long first line', () =>
  {
    const fault = findSpecVersionFault('x'.repeat(500));

    expect(fault?.message).toBe(
      `\`bazel --version\` printed no version line: ${'x'.repeat(200)}…; the Rattle tree needs Bazel 9.3.1.`,
    );
  });

  it('says so for an empty output', () =>
  {
    const fault = findSpecVersionFault('\n');

    expect(fault?.message).toBe('`bazel --version` printed nothing; the Rattle tree needs Bazel 9.3.1.');
  });
});
