import { describe, expect, it } from 'vitest';

import type { NpmReleaseTagFailure, NpmReleaseTagValidation } from './npm-release-tag.ts';

import { formatNpmReleaseTagFailure, validateNpmReleaseTag } from './npm-release-tag.ts';

const validateSpecReleaseTag = (params: {
  tag?: string;
  manifestVersion?: string;
  isOnMain?: boolean;
  registryStatus?: number | null;
}): NpmReleaseTagValidation =>
{
  return validateNpmReleaseTag({
    tag: params.tag ?? 'cli-v0.2.0',
    manifestVersion: params.manifestVersion ?? '0.2.0',
    isOnMain: params.isOnMain ?? true,
    registryStatus: params.registryStatus === undefined ? 404 : params.registryStatus,
  });
};

describe('validateNpmReleaseTag', () =>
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
      failure: { reason: 'registry-status', version: '0.2.0', status: 500 },
      line: 'The read of rattlebell@0.2.0 from the registry gave the status 500.',
    },
    {
      failure: { reason: 'registry-no-answer', version: '0.2.0' },
      line: 'The read of rattlebell@0.2.0 from the registry gave no answer.',
    },
  ])('formats $failure.reason', (testCase) =>
  {
    expect(formatNpmReleaseTagFailure(testCase.failure)).toBe(testCase.line);
  });
});
