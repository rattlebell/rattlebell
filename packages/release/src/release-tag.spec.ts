import { describe, expect, it } from 'vitest';

import type { ReleaseTagFailure, ReleaseTagValidation } from './release-tag.ts';

import { formatReleaseTagFailure, releaseTagToVersion, validateReleaseTag } from './release-tag.ts';

const SPEC_MANIFEST_PATH = 'apps/spec/package.json';

const validateSpecReleaseTag = (params: {
  tag?: string;
  manifestVersion?: string;
  isOnMain?: boolean;
}): ReleaseTagValidation =>
{
  return validateReleaseTag({
    tag: params.tag ?? 'spec-v0.2.0',
    prefix: 'spec-v',
    manifestVersion: params.manifestVersion ?? '0.2.0',
    manifestPath: SPEC_MANIFEST_PATH,
    isOnMain: params.isOnMain ?? true,
  });
};

describe('releaseTagToVersion', () =>
{
  it('cuts the prefix given off the tag', () =>
  {
    expect(releaseTagToVersion('cli-v0.2.0-beta.1', 'cli-v')).toBe('0.2.0-beta.1');
  });

  it('keeps a tag without the prefix whole', () =>
  {
    expect(releaseTagToVersion('checker-v0.2.0', 'cli-v')).toBe('checker-v0.2.0');
  });
});

describe('validateReleaseTag', () =>
{
  it('releases the version of the manifest', () =>
  {
    expect(validateSpecReleaseTag({})).toEqual({ isReleasable: true, version: '0.2.0' });
  });

  it('releases a prerelease', () =>
  {
    expect(validateSpecReleaseTag({ tag: 'spec-v0.2.0-beta.1', manifestVersion: '0.2.0-beta.1' }))
      .toEqual({ isReleasable: true, version: '0.2.0-beta.1' });
  });

  it.each<{ name: string; params: Parameters<typeof validateSpecReleaseTag>[0]; failure: ReleaseTagFailure; }>([
    {
      name: 'a version other than the one of the manifest',
      params: { manifestVersion: '0.1.9' },
      failure: {
        reason: 'version-mismatch',
        tag: 'spec-v0.2.0',
        version: '0.2.0',
        manifestVersion: '0.1.9',
        manifestPath: SPEC_MANIFEST_PATH,
      },
    },
    {
      name: 'a commit not on main',
      params: { isOnMain: false },
      failure: { reason: 'not-on-main', tag: 'spec-v0.2.0' },
    },
    {
      name: 'a version semver cannot parse',
      params: { tag: 'spec-v0.2', manifestVersion: '0.2' },
      failure: { reason: 'version-not-as-printed', version: '0.2' },
    },
    {
      name: 'a version with a leading v, which npm strips',
      params: { tag: 'spec-vv0.2.0', manifestVersion: 'v0.2.0' },
      failure: { reason: 'version-not-as-printed', version: 'v0.2.0' },
    },
    {
      name: 'build metadata, which npm drops',
      params: { tag: 'spec-v0.1.1+build.1', manifestVersion: '0.1.1+build.1' },
      failure: { reason: 'version-not-as-printed', version: '0.1.1+build.1' },
    },
  ])('refuses $name', (testCase) =>
  {
    expect(validateSpecReleaseTag(testCase.params)).toEqual({
      isReleasable: false,
      version: releaseTagToVersion(testCase.params.tag ?? 'spec-v0.2.0', 'spec-v'),
      failures: [testCase.failure],
    });
  });

  it('reports every failed condition, not only the first', () =>
  {
    const validation = validateSpecReleaseTag({
      tag: 'spec-v0.2.0+build.1',
      manifestVersion: '0.1.9',
      isOnMain: false,
    });

    expect(validation).toEqual({
      isReleasable: false,
      version: '0.2.0+build.1',
      failures: [
        {
          reason: 'version-mismatch',
          tag: 'spec-v0.2.0+build.1',
          version: '0.2.0+build.1',
          manifestVersion: '0.1.9',
          manifestPath: SPEC_MANIFEST_PATH,
        },
        { reason: 'not-on-main', tag: 'spec-v0.2.0+build.1' },
        { reason: 'version-not-as-printed', version: '0.2.0+build.1' },
      ],
    });
  });
});

describe('formatReleaseTagFailure', () =>
{
  it.each<{ failure: ReleaseTagFailure; line: string; }>([
    {
      failure: {
        reason: 'version-mismatch',
        tag: 'cli-v0.2.0',
        version: '0.2.0',
        manifestVersion: '0.1.9',
        manifestPath: 'apps/cli/package.json',
      },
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
  ])('formats $failure.reason', (testCase) =>
  {
    expect(formatReleaseTagFailure(testCase.failure)).toBe(testCase.line);
  });
});
