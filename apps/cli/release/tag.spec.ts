import { describe, expect, it } from 'vitest';

import type { ReleaseTagFailure, ReleaseTagValidation } from './tag.ts';

import { formatReleaseTagFailure, releaseTagToVersion, validateReleaseTag } from './tag.ts';

const validateSpecReleaseTag = (params: {
  tag?: string;
  manifestVersion?: string;
  isOnMain?: boolean;
  registryStatus?: number | null;
  changelog?: string;
}): ReleaseTagValidation =>
{
  const tag = params.tag ?? 'cli-v0.2.0';

  return validateReleaseTag({
    tag: tag,
    manifestVersion: params.manifestVersion ?? '0.2.0',
    isOnMain: params.isOnMain ?? true,
    registryStatus: params.registryStatus === undefined ? 404 : params.registryStatus,
    changelog: params.changelog ?? `## ${releaseTagToVersion(tag)}`,
  });
};

describe('releaseTagToVersion', () =>
{
  it('cuts the prefix cli-v off the tag', () =>
  {
    expect(releaseTagToVersion('cli-v0.2.0-beta.1')).toBe('0.2.0-beta.1');
  });
});

describe('validateReleaseTag', () =>
{
  it('releases a version under latest', () =>
  {
    expect(validateSpecReleaseTag({})).toEqual({ isReleasable: true, distTag: 'latest' });
  });

  it('releases a prerelease under next', () =>
  {
    expect(validateSpecReleaseTag({ tag: 'cli-v0.2.0-beta.1', manifestVersion: '0.2.0-beta.1' }))
      .toEqual({ isReleasable: true, distTag: 'next' });
  });

  it('refuses build metadata, which npm drops, though the read of the registry misses the version without it', () =>
  {
    expect(validateSpecReleaseTag({ tag: 'cli-v0.1.1+build.1', manifestVersion: '0.1.1+build.1', registryStatus: 404 }))
      .toEqual({ isReleasable: false, failures: [{ reason: 'version-not-as-printed', version: '0.1.1+build.1' }] });
  });

  it.each<{ name: string; params: Parameters<typeof validateSpecReleaseTag>[0]; failure: ReleaseTagFailure; }>([
    {
      name: 'a version other than the one of the manifest',
      params: { manifestVersion: '0.1.9' },
      failure: { reason: 'version-mismatch', tag: 'cli-v0.2.0', version: '0.2.0', manifestVersion: '0.1.9' },
    },
    {
      name: 'a commit not on main',
      params: { isOnMain: false },
      failure: { reason: 'not-on-main', tag: 'cli-v0.2.0' },
    },
    {
      name: 'a version semver cannot parse',
      params: { tag: 'cli-v0.2', manifestVersion: '0.2' },
      failure: { reason: 'version-not-as-printed', version: '0.2' },
    },
    {
      name: 'a version with a leading v, which npm strips',
      params: { tag: 'cli-vv0.2.0', manifestVersion: 'v0.2.0' },
      failure: { reason: 'version-not-as-printed', version: 'v0.2.0' },
    },
    {
      name: 'a version npm already holds',
      params: { registryStatus: 200 },
      failure: { reason: 'already-published', version: '0.2.0' },
    },
    {
      name: 'another status of the registry',
      params: { registryStatus: 500 },
      failure: { reason: 'registry-status', version: '0.2.0', status: 500 },
    },
    {
      name: 'no answer of the registry',
      params: { registryStatus: null },
      failure: { reason: 'registry-no-answer', version: '0.2.0' },
    },
    {
      name: 'a changelog without the section of the version',
      params: { changelog: ['# Changelog', '', '## 0.1.9', '', '- add bell outdated (#4)'].join('\n') },
      failure: { reason: 'changelog-section-missing', version: '0.2.0' },
    },
  ])('refuses $name', (testCase) =>
  {
    expect(validateSpecReleaseTag(testCase.params)).toEqual({ isReleasable: false, failures: [testCase.failure] });
  });

  it('reports every failed condition, not only the first', () =>
  {
    const validation = validateSpecReleaseTag({
      tag: 'cli-v0.2.0+build.1',
      manifestVersion: '0.1.9',
      isOnMain: false,
      registryStatus: 200,
      changelog: '# Changelog',
    });

    expect(validation).toEqual({
      isReleasable: false,
      failures: [
        { reason: 'version-mismatch', tag: 'cli-v0.2.0+build.1', version: '0.2.0+build.1', manifestVersion: '0.1.9' },
        { reason: 'not-on-main', tag: 'cli-v0.2.0+build.1' },
        { reason: 'version-not-as-printed', version: '0.2.0+build.1' },
        { reason: 'already-published', version: '0.2.0+build.1' },
        { reason: 'changelog-section-missing', version: '0.2.0+build.1' },
      ],
    });
  });
});

describe('formatReleaseTagFailure', () =>
{
  it.each<{ failure: ReleaseTagFailure; line: string; }>([
    {
      failure: { reason: 'version-mismatch', tag: 'cli-v0.2.0', version: '0.2.0', manifestVersion: '0.1.9' },
      line: 'The tag cli-v0.2.0 names the version 0.2.0, but apps/cli/package.json holds 0.1.9.',
    },
    {
      failure: { reason: 'not-on-main', tag: 'cli-v0.2.0' },
      line: 'The commit of the tag cli-v0.2.0 is not part of main.',
    },
    {
      failure: { reason: 'version-not-as-printed', version: '0.1.1+build.1' },
      line: 'The version 0.1.1+build.1 is no semantic version as npm publishes it: no leading v, no build metadata.',
    },
    {
      failure: { reason: 'already-published', version: '0.2.0' },
      line: 'npm already holds rattlebell@0.2.0.',
    },
    {
      failure: { reason: 'registry-status', version: '0.2.0', status: 500 },
      line: 'The read of rattlebell@0.2.0 from the registry gave the status 500.',
    },
    {
      failure: { reason: 'registry-no-answer', version: '0.2.0' },
      line: 'The read of rattlebell@0.2.0 from the registry gave no answer.',
    },
    {
      failure: { reason: 'changelog-section-missing', version: '0.2.0' },
      line: 'apps/cli/CHANGELOG.md holds no section of the version 0.2.0.',
    },
  ])('formats $failure.reason', (testCase) =>
  {
    expect(formatReleaseTagFailure(testCase.failure)).toBe(testCase.line);
  });
});
