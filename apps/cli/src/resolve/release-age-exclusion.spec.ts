import type { VersionRefusalTooYoung } from '@rattlebell/resolver/version-refusals';

import { describe, expect, it } from 'vitest';

import type { ProjectManifest } from '@rattlebell/contract/manifest';

import type { ReleaseAgeHold } from './resolve.ts';

import { overridesSchema } from '@rattlebell/contract/manifest';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import { buildSpecManifest } from '../testing/dependency-commands.ts';
import { buildReleaseAgeExclusion, formatReleaseAgeExclusion, listTakingCommands } from './release-age-exclusion.ts';

const provedTooYoung: VersionRefusalTooYoung = {
  kind: 'too-young',
  comesOfAgeAt: '2026-06-03T19:00:00.000Z',
  remainingMs: 241_200_000,
  acceptanceRefusal: null,
};

type HoldFixture = {
  // The versions left out, too young themselves unless old names them.
  versions: Record<string, string>;
  // The young packages beside them.
  below?: Record<string, string>;
  // Those of versions that are old enough.
  old?: string[];
  // Those of versions with nothing young in their reach.
  unneeding?: string[];
};

const buildHold = (fixture: HoldFixture): ReleaseAgeHold =>
{
  const versions = Object.entries(fixture.versions).map(([name, version]) =>
  {
    return { name: packageNameSchema.parse(name), version: versionSchema.parse(version) };
  });
  const [first, ...further] = Object.entries({ ...fixture.versions, ...fixture.below })
    .filter(([name]) => fixture.old?.includes(name) !== true)
    .map(([name, version]) =>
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

  const needingNames = versions.map(({ name }) => name).filter((name) => fixture.unneeding?.includes(name) !== true);

  return { versions: versions, youngVersions: [first, ...further], namesNeedingYoungVersion: new Set(needingNames) };
};

const formatExclusion = (manifest: ProjectManifest, hold: HoldFixture): string =>
{
  return formatReleaseAgeExclusion(
    buildReleaseAgeExclusion({ manifest: manifest, hold: buildHold(hold), registry: null }),
  );
};

describe('listTakingCommands', () =>
{
  const listCommands = (manifest: ProjectManifest, versions: Record<string, string>): string[] | null =>
  {
    return listTakingCommands({
      manifest: manifest,
      versions: Object.entries(versions).map(([name, version]) =>
      {
        return { name: packageNameSchema.parse(name), version: versionSchema.parse(version) };
      }),
      options: {},
      registry: null,
    });
  };

  it.each<{ title: string; manifest: ProjectManifest; versions: Record<string, string>; commands: string[] | null; }>([
    {
      title: 'the declared range that admits the version',
      manifest: buildSpecManifest({ json: '~1.1.0' }),
      versions: { json: '1.1.2' },
      commands: ['bell add json@~1.1.0'],
    },
    {
      title: 'a caret range on a version outside the declared one, also on an older version',
      manifest: buildSpecManifest({ http: '^1.0.0', json: '^2.0.0' }),
      versions: { http: '2.0.0', json: '1.1.0' },
      commands: ['bell add http@^2.0.0 json@^1.1.0'],
    },
    {
      title: 'the list dependencies for a package of failedProofDependencies, one call for both',
      manifest: buildSpecManifest({ http: '^1.0.0' }, { failedProofDependencies: { json: '1.0.0' } }),
      versions: { http: '1.1.0', json: '1.1.0' },
      commands: ['bell add http@^1.0.0 json@^1.1.0'],
    },
    {
      title: 'nothing where the project does not list one of the packages',
      manifest: buildSpecManifest({ http: '^1.0.0' }),
      versions: { http: '1.1.0', json: '1.1.0' },
      commands: null,
    },
    {
      title: 'nothing for a path dependency',
      manifest: buildSpecManifest({ json: { path: '../json' } }),
      versions: { json: '1.1.0' },
      commands: null,
    },
    {
      title: 'no call for no version',
      manifest: buildSpecManifest({ http: '^1.0.0' }),
      versions: {},
      commands: [],
    },
  ])('names $title', ({ manifest, versions, commands }) =>
  {
    expect(listCommands(manifest, versions)).toEqual(commands);
  });

  it('keeps the options and the registry of the call', () =>
  {
    expect(listTakingCommands({
      manifest: buildSpecManifest({ json: '^1.0.0' }),
      versions: [{ name: packageNameSchema.parse('json'), version: versionSchema.parse('1.1.0') }],
      options: { 'allow-young': true },
      registry: 'https://r.test',
    })).toEqual(['bell add --allow-young --registry https://r.test json@^1.0.0']);
  });
});

describe('buildReleaseAgeExclusion and formatReleaseAgeExclusion', () =>
{
  it('takes a package of failedProofDependencies to dependencies once the entries stand', () =>
  {
    const exclusion = buildReleaseAgeExclusion({
      manifest: buildSpecManifest({}, { failedProofDependencies: { json: '1.0.0' } }),
      hold: buildHold({ versions: { json: '1.1.0' } }),
      registry: null,
    });

    expect(exclusion.commandsAfterEntries).toEqual(['bell add json@^1.1.0']);
  });

  it.each<{ title: string; manifest: ProjectManifest; hold: HoldFixture; calls: string; }>([
    {
      title: 'the declared range of a version it admits',
      manifest: buildSpecManifest({ json: '~1.1.0' }),
      hold: { versions: { json: '1.1.0' } },
      calls: '`bell add --allow-young json@~1.1.0`',
    },
    {
      title: 'a new range for a version outside the declared one',
      manifest: buildSpecManifest({ json: '^0.1.0' }),
      hold: { versions: { json: '0.2.0' } },
      calls: '`bell add --allow-young json@^0.2.0`',
    },
    {
      title: 'the flag of unsafeDependencies for a package of that list',
      manifest: buildSpecManifest({}, { unsafeDependencies: { json: '^0.1.0' } }),
      hold: { versions: { json: '0.2.0' } },
      calls: '`bell add --allow-young json@^0.2.0 --unsafe`',
    },
    {
      title: 'one call per list of the manifest',
      manifest: buildSpecManifest({ json: '^1.0.0', yaml: '^1.0.0' }, { unsafeDependencies: { toml: '^1.0.0' } }),
      hold: { versions: { json: '1.1.0', toml: '1.1.0', yaml: '1.1.0' } },
      calls: '`bell add --allow-young json@^1.0.0 yaml@^1.0.0` and `bell add --allow-young toml@^1.0.0 --unsafe`',
    },
    {
      title: 'one call per list also where the first one writes the entry of both',
      manifest: buildSpecManifest({ acme__tls: '^0.1.0' }, { unsafeDependencies: { acme__bytes: '^0.1.0' } }),
      hold: { versions: { acme__bytes: '0.1.1', acme__tls: '0.1.1' } },
      calls: '`bell add --allow-young @acme/tls@^0.1.0` and `bell add --allow-young @acme/bytes@^0.1.0 --unsafe`',
    },
    {
      title: 'the declared range beside an override, which holds in its place',
      manifest: { ...buildSpecManifest({ json: '^1.0.0' }), overrides: overridesSchema.parse({ json: '^2.0.0' }) },
      hold: { versions: { json: '2.1.0' } },
      calls: '`bell add --allow-young json@^1.0.0`',
    },
    {
      title: 'no --allow-failed-proof for a package of that list, whose newer version is proved',
      manifest: {
        ...buildSpecManifest({}, { failedProofDependencies: { json: '1.0.0' } }),
        overrides: overridesSchema.parse({ json: '^1.0.0' }),
      },
      hold: { versions: { json: '1.1.0' } },
      calls: '`bell add --allow-young json@^1.1.0`',
    },
    {
      title: 'a version that is old enough and needs a young one below it',
      manifest: buildSpecManifest({ acme__tls: '^0.1.0' }),
      hold: { versions: { acme__tls: '0.1.1' }, below: { acme__bytes: '0.1.1' }, old: ['acme__tls'] },
      calls: '`bell add --allow-young @acme/tls@^0.1.0`',
    },
  ])('names $title', ({ manifest, hold, calls }) =>
  {
    expect(formatExclusion(manifest, hold)).toMatch(/^To take .* now, run /u);
    expect(formatExclusion(manifest, hold).split(' now, run ')[1]).toBe(`${calls}.`);
  });

  it('keeps the registry in each bell add, and the entries the calls write', () =>
  {
    const exclusion = buildReleaseAgeExclusion({
      manifest: buildSpecManifest({ acme__tls: '^0.1.0' }),
      hold: buildHold({ versions: { acme__tls: '0.2.0' }, below: { acme__bytes: '0.1.1', json: '1.1.0' } }),
      registry: 'https://r.test',
    });

    expect(exclusion).toEqual({
      versions: [{ name: 'acme__tls', version: '0.2.0', outgrownList: 'dependencies' }],
      entries: ['acme__*', 'json'],
      addCommands: ['bell add --allow-young --registry https://r.test @acme/tls@^0.2.0'],
      commandsAfterEntries: ['bell add --registry https://r.test @acme/tls@^0.2.0'],
    });
  });

  it('keeps the registry in each command to run after the entries stand', () =>
  {
    const exclusion = buildReleaseAgeExclusion({
      manifest: buildSpecManifest({ json: '^0.1.0' }),
      hold: buildHold({ versions: { json: '0.2.0', zip: '1.1.0' } }),
      registry: 'https://r.test',
    });

    expect(exclusion.commandsAfterEntries).toEqual([
      'bell add --registry https://r.test json@^0.2.0',
      'bell update --registry https://r.test zip',
    ]);
  });

  it.each<{ title: string; manifest: ProjectManifest; hold: HoldFixture; text: string; }>([
    {
      title: 'a package that only another package needs',
      manifest: buildSpecManifest({ json: '^0.1.0' }),
      hold: { versions: { json: '0.2.0', zip: '1.1.0' } },
      text:
        'add "json", "zip" to minimumReleaseAgeExclude in rattlebell.json, then run `bell add json@^0.2.0` and `bell update zip`.',
    },
    {
      title: 'a package with nothing young in its reach, which the option leaves at its lock',
      manifest: buildSpecManifest({ json: '^1.0.0' }),
      hold: { versions: { json: '1.1.0' }, below: { http: '2.0.0' }, old: ['json'], unneeding: ['json'] },
      text: 'add "http" to minimumReleaseAgeExclude in rattlebell.json, then run `bell update json`.',
    },
    {
      title: 'two lists where one version stands on the young one of the other',
      manifest: buildSpecManifest({ json: '^1.0.0' }, { unsafeDependencies: { http: '^1.0.0' } }),
      hold: { versions: { http: '1.1.0', json: '1.1.0' }, old: ['http'] },
      text: 'add "json" to minimumReleaseAgeExclude in rattlebell.json, then run `bell update http json`.',
    },
  ])('names the entries to write by hand, and no call, for $title', ({ manifest, hold, text }) =>
  {
    expect(buildReleaseAgeExclusion({ manifest: manifest, hold: buildHold(hold), registry: null }).addCommands)
      .toEqual([]);
    expect(formatExclusion(manifest, hold).split(' now, ')[1]).toBe(text);
  });

  it('bounds the versions it names, and never the call, which has to work as it stands', () =>
  {
    const names = ['aa', 'bb', 'cc', 'dd', 'ee', 'ff', 'gg'];
    const manifest = buildSpecManifest(Object.fromEntries(names.map((name) => [`acme__${name}`, '^1.0.0'])));
    const text = formatExclusion(manifest, {
      versions: Object.fromEntries(names.map((name) => [`acme__${name}`, '1.1.0'])),
    });

    expect(text).toBe(
      'To take @acme/aa 1.1.0, @acme/bb 1.1.0, @acme/cc 1.1.0, @acme/dd 1.1.0, @acme/ee 1.1.0, and 2 more now, run `bell add --allow-young @acme/aa@^1.0.0 @acme/bb@^1.0.0 @acme/cc@^1.0.0 @acme/dd@^1.0.0 @acme/ee@^1.0.0 @acme/ff@^1.0.0 @acme/gg@^1.0.0`.',
    );
  });

  it('names bell update alone for many versions to take by hand', () =>
  {
    const names = ['aa', 'bb', 'cc', 'dd', 'ee', 'ff', 'gg'];
    const text = formatExclusion(buildSpecManifest({ http: '^1.0.0' }), {
      versions: Object.fromEntries(names.map((name) => [`acme__${name}`, '1.1.0'])),
    });

    expect(text).toBe(
      'To take @acme/aa 1.1.0, @acme/bb 1.1.0, @acme/cc 1.1.0, @acme/dd 1.1.0, @acme/ee 1.1.0, and 2 more now, add "acme__*" to minimumReleaseAgeExclude in rattlebell.json, then run `bell update`.',
    );
  });
});
