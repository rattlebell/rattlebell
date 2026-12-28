import { describe, expect, it } from 'vitest';

import type { ReleaseAgeHold } from './resolve.ts';
import type { VersionRefusalTooYoung } from './version-refusals.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import { buildSpecManifest } from '../testing/dependency-commands.ts';
import { buildReleaseAgeExclusion, formatReleaseAgeExclusion } from './release-age-exclusion.ts';

const provedTooYoung: VersionRefusalTooYoung = {
  kind: 'too-young',
  comesOfAgeAt: '2026-06-03T19:00:00.000Z',
  remainingMs: 241_200_000,
  acceptanceRefusal: null,
};

// The versions left out, and beside them the young packages below them.
const buildHold = (params: {
  versions: Record<string, string>;
  below?: Record<string, string>;
}): ReleaseAgeHold =>
{
  const versions = Object.entries(params.versions).map(([name, version]) =>
  {
    return { name: packageNameSchema.parse(name), version: versionSchema.parse(version) };
  });
  const [first, ...further] = Object.entries({ ...params.versions, ...params.below }).map(([name, version]) =>
  {
    return {
      name: packageNameSchema.parse(name),
      version: versionSchema.parse(version),
      publishedAt: '2026-05-31T19:00:00.000Z',
      reason: provedTooYoung,
    };
  });

  if (first === undefined)
  {
    throw new Error('A hold names at least one young version.');
  }

  return { versions: versions, youngVersions: [first, ...further] };
};

const formatExclusion = (manifest: Parameters<typeof buildReleaseAgeExclusion>[0], hold: ReleaseAgeHold): string =>
{
  return formatReleaseAgeExclusion(buildReleaseAgeExclusion(manifest, hold));
};

describe('buildReleaseAgeExclusion and formatReleaseAgeExclusion', () =>
{
  it('names bell update for a version the range of the project admits', () =>
  {
    const text = formatExclusion(buildSpecManifest({ json: '^1.0.0' }), buildHold({ versions: { json: '1.1.0' } }));

    expect(text).toBe(
      'To take json 1.1.0 now, add "json" to minimumReleaseAgeExclude in rattlebell.json, then run `bell update json`.',
    );
  });

  it('names bell add with a new range for a version outside the range of the project', () =>
  {
    const text = formatExclusion(buildSpecManifest({ json: '^0.1.0' }), buildHold({ versions: { json: '0.2.0' } }));

    expect(text).toBe(
      'To take json 0.2.0 now, add "json" to minimumReleaseAgeExclude in rattlebell.json, then run `bell add json@^0.2.0`.',
    );
  });

  it('keeps the list of a package of unsafeDependencies in the command that changes its range', () =>
  {
    const manifest = buildSpecManifest({}, { unsafeDependencies: { json: '^0.1.0' } });
    const text = formatExclusion(manifest, buildHold({ versions: { json: '0.2.0' } }));

    expect(text).toContain('then run `bell add json@^0.2.0 --unsafe`.');
  });

  it('names every package below that is too young as well, those of one scope by the scope alone', () =>
  {
    const text = formatExclusion(
      buildSpecManifest({ acme__tls: '^0.1.0' }),
      buildHold({
        versions: { acme__tls: '0.1.1' },
        below: { acme__bytes: '0.1.1', acme__crypto: '0.1.2', json: '1.1.0' },
      }),
    );

    expect(text).toBe(
      'To take @acme/tls 0.1.1 now, add "acme__*", "json" to minimumReleaseAgeExclude in rattlebell.json, then run `bell update @acme/tls`.',
    );
  });

  it('says it once for many packages, with a bounded list of them', () =>
  {
    const names = ['aa', 'bb', 'cc', 'dd', 'ee', 'ff', 'gg'];
    const text = formatExclusion(
      buildSpecManifest(Object.fromEntries(names.map((name) => [`acme__${name}`, '^1.0.0']))),
      buildHold({ versions: Object.fromEntries(names.map((name) => [`acme__${name}`, '1.1.0'])) }),
    );

    expect(text).toBe(
      'To take @acme/aa 1.1.0, @acme/bb 1.1.0, @acme/cc 1.1.0, @acme/dd 1.1.0, @acme/ee 1.1.0, and 2 more now, add "acme__*" to minimumReleaseAgeExclude in rattlebell.json, then run `bell update`.',
    );
  });
});
