import { describe, expect, it } from 'vitest';

import { findBazelVersionFault } from './bazel-version.ts';

const REQUIRED_VERSION_TEXT = '9.3.1\n';

describe('findBazelVersionFault', () =>
{
  it.each<{ title: string; versionOutput: string; }>([
    { title: 'the version line alone', versionOutput: 'bazel 9.3.1\n' },
    { title: 'lines of a wrapper before the version line', versionOutput: 'Downloading Bazel 9.3.1…\nbazel 9.3.1\n' },
    { title: 'line ends of Windows', versionOutput: 'bazel 9.3.1\r\n' },
  ])('passes the required version for $title', (testCase) =>
  {
    expect(findBazelVersionFault({ requiredVersionText: REQUIRED_VERSION_TEXT, versionOutput: testCase.versionOutput }))
      .toBeNull();
  });

  it('names both versions for another version of Bazel', () =>
  {
    expect(findBazelVersionFault({ requiredVersionText: REQUIRED_VERSION_TEXT, versionOutput: 'bazel 9.2.0\n' }))
      .toEqual({
        code: 'bazel-version-mismatch',
        message: '`bazel --version` printed Bazel 9.2.0; the Rattle tree needs Bazel 9.3.1.',
        fix:
          'Install Bazelisk as `bazel` on the PATH, which runs the version that the .bazelversion of the Rattle tree names, then run `bell check` again.',
      });
  });

  it('reads the last version line', () =>
  {
    const fault = findBazelVersionFault({
      requiredVersionText: REQUIRED_VERSION_TEXT,
      versionOutput: 'bazel 9.3.1\nbazel no_version\n',
    });

    expect(fault?.message).toBe('`bazel --version` printed Bazel no_version; the Rattle tree needs Bazel 9.3.1.');
  });

  it('names the first line of an output without a version line', () =>
  {
    const fault = findBazelVersionFault({
      requiredVersionText: REQUIRED_VERSION_TEXT,
      versionOutput: 'command not understood: --version\nusage: bazel <command>\n',
    });

    expect(fault?.code).toBe('bazel-version-mismatch');
    expect(fault?.message).toBe(
      '`bazel --version` printed no version line: command not understood: --version; the Rattle tree needs Bazel 9.3.1.',
    );
  });

  it('quotes at most 200 characters of a long first line', () =>
  {
    const fault = findBazelVersionFault({ requiredVersionText: REQUIRED_VERSION_TEXT, versionOutput: 'x'.repeat(500) });

    expect(fault?.message).toBe(
      `\`bazel --version\` printed no version line: ${'x'.repeat(200)}…; the Rattle tree needs Bazel 9.3.1.`,
    );
  });

  it('says so for an empty output', () =>
  {
    const fault = findBazelVersionFault({ requiredVersionText: REQUIRED_VERSION_TEXT, versionOutput: '\n' });

    expect(fault?.message).toBe('`bazel --version` printed nothing; the Rattle tree needs Bazel 9.3.1.');
  });
});
