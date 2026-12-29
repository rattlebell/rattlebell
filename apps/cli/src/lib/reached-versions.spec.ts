import { describe, expect, it } from 'vitest';

import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import { buildNoVersionReachedError, formatReachedVersions } from './reached-versions.ts';

const name = packageNameSchema.parse('acme__http');

describe('buildNoVersionReachedError', () =>
{
  it.each([
    {
      rangeText: null,
      versionText: 'published version' as const,
      message: 'The package @acme/http has no published version, so nothing changed.',
      fix: '`bell info @acme/http` lists its versions.',
    },
    {
      rangeText: '^9',
      versionText: 'published version' as const,
      message: 'The package @acme/http has no published version in the range ^9, so nothing changed.',
      fix: '`bell info @acme/http` lists its versions. Run the command again with a range that holds a published one.',
    },
    {
      rangeText: '>=9.0.0',
      versionText: 'version' as const,
      message: 'The package @acme/http has no version in the range >=9.0.0, so nothing changed.',
      fix: '`bell info @acme/http` lists its versions. Run the command again with a range that holds one.',
    },
  ])('says that no $versionText is in the range $rangeText', ({ rangeText, versionText, message, fix }) =>
  {
    expect(buildNoVersionReachedError({ name: name, rangeText: rangeText, versionText: versionText })).toEqual({
      code: 'version-unsatisfied',
      message: message,
      fix: fix,
    });
  });
});

describe('formatReachedVersions', () =>
{
  it('names a single version by its number, and several by their count', () =>
  {
    const versions = ['1.0.0', '1.1.0'].map((version) => versionSchema.parse(version));

    expect(formatReachedVersions({ name: name, versions: versions.slice(0, 1) })).toBe('@acme/http 1.0.0');
    expect(formatReachedVersions({ name: name, versions: versions })).toBe('2 versions of @acme/http');
  });
});
