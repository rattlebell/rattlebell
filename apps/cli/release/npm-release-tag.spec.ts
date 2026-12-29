import { versionSchema } from '@rattlebell/contract/versions';
import { releaseTagToVersion } from '@rattlebell/release/release-tag';
import { describe, expect, it } from 'vitest';

import type { NpmReleaseTagFailure, NpmReleaseTagValidation } from './npm-release-tag.ts';

import { CLI_RELEASE_TAG_PREFIX, formatNpmReleaseTagFailure, validateNpmReleaseTag } from './npm-release-tag.ts';

const validateSpecReleaseTag = (params: {
  tag?: string;
  manifestVersion?: string;
  isOnMain?: boolean;
  registryStatus?: number | null;
  latest?: string | null;
  changelog?: string;
}): NpmReleaseTagValidation =>
{
  const tag = params.tag ?? 'cli-v0.2.0';

  return validateNpmReleaseTag({
    tag: tag,
    manifestVersion: params.manifestVersion ?? '0.2.0',
    isOnMain: params.isOnMain ?? true,
    registryStatus: params.registryStatus === undefined ? 404 : params.registryStatus,
    latest: params.latest === null ? null : versionSchema.parse(params.latest ?? '0.1.9'),
    changelog: params.changelog ?? `## ${releaseTagToVersion(tag, CLI_RELEASE_TAG_PREFIX)}`,
  });
};

describe('validateNpmReleaseTag', () =>
{
  it('releases a version under latest', () =>
  {
    expect(validateSpecReleaseTag({})).toEqual({ isReleasable: true, version: '0.2.0', distTag: 'latest' });
  });

  it('releases a prerelease under next', () =>
  {
    expect(validateSpecReleaseTag({ tag: 'cli-v0.2.0-beta.1', manifestVersion: '0.2.0-beta.1', latest: null }))
      .toEqual({ isReleasable: true, version: '0.2.0-beta.1', distTag: 'next' });
  });

  it('lets 0.10.0 follow 0.9.9 on latest', () =>
  {
    expect(validateSpecReleaseTag({ tag: 'cli-v0.10.0', manifestVersion: '0.10.0', latest: '0.9.9' }))
      .toEqual({ isReleasable: true, version: '0.10.0', distTag: 'latest' });
  });

  it.each(['0.12.2', '0.12.3', '0.100.0'])('refuses to publish a cancelled 0.12.2 after latest reached %s', (latest) =>
  {
    expect(validateSpecReleaseTag({ tag: 'cli-v0.12.2', manifestVersion: '0.12.2', latest: latest }))
      .toEqual({ isReleasable: false, failures: [{ reason: 'latest-not-older', version: '0.12.2', latest: latest }] });
  });

  it('holds a stable release back where npm does not give a usable latest', () =>
  {
    expect(validateSpecReleaseTag({ latest: null }))
      .toEqual({ isReleasable: false, failures: [{ reason: 'latest-unknown' }] });
  });

  it('refuses build metadata, which npm drops, though the read of the registry misses the version without it', () =>
  {
    expect(validateSpecReleaseTag({ tag: 'cli-v0.1.1+build.1', manifestVersion: '0.1.1+build.1', registryStatus: 404 }))
      .toEqual({ isReleasable: false, failures: [{ reason: 'version-not-as-printed', version: '0.1.1+build.1' }] });
  });

  it('names apps/cli/package.json in a version mismatch', () =>
  {
    expect(validateSpecReleaseTag({ manifestVersion: '0.1.9' })).toEqual({
      isReleasable: false,
      failures: [{
        reason: 'version-mismatch',
        tag: 'cli-v0.2.0',
        version: '0.2.0',
        manifestVersion: '0.1.9',
        manifestPath: 'apps/cli/package.json',
      }],
    });
  });

  it.each<{ name: string; params: Parameters<typeof validateSpecReleaseTag>[0]; failure: NpmReleaseTagFailure; }>([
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
        {
          reason: 'version-mismatch',
          tag: 'cli-v0.2.0+build.1',
          version: '0.2.0+build.1',
          manifestVersion: '0.1.9',
          manifestPath: 'apps/cli/package.json',
        },
        { reason: 'not-on-main', tag: 'cli-v0.2.0+build.1' },
        { reason: 'version-not-as-printed', version: '0.2.0+build.1' },
        { reason: 'already-published', version: '0.2.0+build.1' },
        { reason: 'changelog-section-missing', version: '0.2.0+build.1' },
      ],
    });
  });
});

describe('formatNpmReleaseTagFailure', () =>
{
  it.each<{ failure: NpmReleaseTagFailure; line: string; }>([
    {
      failure: { reason: 'not-on-main', tag: 'cli-v0.2.0' },
      line: 'The commit of the tag cli-v0.2.0 is not part of main.',
    },
    {
      failure: { reason: 'already-published', version: '0.2.0' },
      line: 'npm already holds rattlebell@0.2.0.',
    },
    {
      failure: { reason: 'latest-not-older', version: '0.12.2', latest: '0.12.3' },
      line: 'Cannot publish 0.12.2 as latest. npm already points to 0.12.3.',
    },
    {
      failure: { reason: 'latest-unknown' },
      line: 'Could not read the latest version of rattlebell from npm. Try again when the registry answers.',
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
    expect(formatNpmReleaseTagFailure(testCase.failure)).toBe(testCase.line);
  });
});
