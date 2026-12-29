import { describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageDocument, VersionYank } from '@rattlebell/contract/package-document';
import type { CandidateContext } from '@rattlebell/resolver/version-refusals';

import type { SpecAgedVersion } from '../testing/package-documents.ts';
import type { ResolvedPackage } from './published-package.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import {
  buildSpecAcceptedCheck,
  buildSpecProgramCheck,
  buildSpecServedProgram,
  specCompiler,
  specOtherCompiler,
} from '@rattlebell/contract/package-document.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';
import { buildContradictingDependencies } from '@rattlebell/resolver/contradicting-packages.fixtures';
import { buildCandidateContext } from '@rattlebell/resolver/version-refusals';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildSpecAgedPackageDocument, buildSpecIntegrity } from '../testing/package-documents.ts';
import { isVersionRefusalError, resolvePublishedPackage } from './published-package.ts';

const NOW = new Date('2026-06-01T00:00:00.000Z');

const buildYank = (message: string): VersionYank =>
{
  return { message: message, yankedAt: '2026-05-20T00:00:00.000Z' };
};

const buildDocument = (name: string, versions: SpecAgedVersion[]): PackageDocument =>
{
  return buildSpecAgedPackageDocument({ name: name, now: NOW, versions: versions });
};

const resolveWithFix = (params: {
  documents: PackageDocument[];
  version: string | null;
  otherVersionFix: string | null;
  // Left out for a call that waits for the age and keeps no version yet.
  context?: Partial<Pick<CandidateContext, 'young' | 'yanked' | 'ageMetVersions'>>;
}): Promise<BellResult<ResolvedPackage>> =>
{
  return resolvePublishedPackage({
    name: packageNameSchema.parse('acme__http'),
    version: params.version === null ? null : versionSchema.parse(params.version),
    otherVersionFix: params.otherVersionFix,
    loadDocument: (name) =>
    {
      const document = params.documents.find((candidate) => candidate.name === name);

      return Promise.resolve(
        document === undefined
          ? { success: false, error: { code: 'not-found', message: `There is no ${name}.`, fix: 'Check it.' } }
          : { success: true, value: document },
      );
    },
    context: buildCandidateContext({ now: NOW, ...params.context }),
  });
};

const resolve = (
  documents: PackageDocument[],
  version: string | null = null,
): Promise<BellResult<ResolvedPackage>> =>
{
  return resolveWithFix({ documents: documents, version: version, otherVersionFix: null });
};

// Proved with json 1.1.0 and text 1.0.0, and before that with json 1.0.0 and text 1.0.0, each with a file of its own.
const httpDocument = buildDocument('acme__http', [{
  version: '1.2.0',
  dependencies: { json: '^1.0.0' },
  platform: [buildSpecProgramCheck([
    { dependencies: { json: '1.1.0', text: '1.0.0' }, programs: [buildSpecServedProgram({ name: 'newer' })] },
    { dependencies: { json: '1.0.0', text: '1.0.0' }, programs: [buildSpecServedProgram({ name: 'older' })] },
  ])],
}]);

const textDocument = buildDocument('text', [{ version: '1.0.0' }]);

const jsonCheck = buildSpecAcceptedCheck([{ text: '1.0.0' }]);

const buildJsonDocument = (newer: Partial<SpecAgedVersion>, older: Partial<SpecAgedVersion> = {}): PackageDocument =>
{
  const shared = { dependencies: { text: '^1.0.0' }, platform: [jsonCheck] };

  return buildDocument('json', [
    { version: '1.0.0', ...shared, ...older },
    { version: '1.1.0', ...shared, ...newer },
  ]);
};

const listProgramNames = (resolved: ResolvedPackage): string[] | null =>
{
  return resolved.programSet?.programs.map((program) => program.name) ?? null;
};

const listDependencyTexts = (resolved: ResolvedPackage): string[] =>
{
  return resolved.dependencies.map((dependency) => `${dependency.name}@${dependency.version}`);
};

describe('resolvePublishedPackage', () =>
{
  it('answers the newest version with every version below it and the programs of that very combination', async () =>
  {
    const resolved = getSpecValue(await resolve([httpDocument, buildJsonDocument({}), textDocument]));

    expect(resolved).toMatchObject({
      name: 'acme__http',
      owner: 'acme',
      version: { version: '1.2.0' },
      dependencies: [
        { name: 'json', version: '1.1.0', integrity: buildSpecIntegrity('json', '1.1.0') },
        { name: 'text', version: '1.0.0', integrity: buildSpecIntegrity('text', '1.0.0') },
      ],
      provedWith: specCompiler,
      passedOver: [],
    });
    expect(listProgramNames(resolved)).toEqual(['newer']);
  });

  it.each<{ title: string; newer: Partial<SpecAgedVersion>; }>([
    { title: 'yanked', newer: { yank: buildYank('Corrupts the cache.') } },
    { title: 'younger than 72 hours', newer: { hoursAgo: 71 } },
    { title: 'refused since', newer: { platform: 'refused' } },
    { title: 'unpublished', newer: { state: 'unpublished' } },
  ])('passes over the newer combination whose dependency is $title', async (example) =>
  {
    const resolved = getSpecValue(await resolve([httpDocument, buildJsonDocument(example.newer), textDocument]));

    expect(listDependencyTexts(resolved)).toEqual(['json@1.0.0', 'text@1.0.0']);
    expect(listProgramNames(resolved)).toEqual(['older']);
  });

  it('finds the programs by the whole combination, so one that names more or fewer packages is another one', async () =>
  {
    const document = buildDocument('acme__http', [{
      version: '1.2.0',
      dependencies: { json: '^1.0.0' },
      platform: [buildSpecProgramCheck([
        { dependencies: { json: '1.1.0' }, programs: [buildSpecServedProgram({ name: 'fewer' })] },
        {
          dependencies: { json: '1.1.0', text: '1.0.0', yaml: '1.0.0' },
          programs: [buildSpecServedProgram({ name: 'more' })],
        },
      ])],
    }]);
    const resolved = getSpecValue(await resolve([document, buildJsonDocument({}), textDocument]));

    expect(listDependencyTexts(resolved)).toEqual(['json@1.1.0', 'text@1.0.0']);
    expect(resolved.programSet).toBeNull();
  });

  it('takes the programs and the compiler of the check that counts, the one with the newest compiler', async () =>
  {
    const document = buildDocument('acme__http', [{
      version: '1.2.0',
      platform: [
        buildSpecProgramCheck(
          [{ dependencies: {}, programs: [buildSpecServedProgram({ name: 'other' })] }],
          specOtherCompiler,
        ),
        buildSpecProgramCheck([{ dependencies: {}, programs: [buildSpecServedProgram({ name: 'http' })] }]),
      ],
    }]);
    const resolved = getSpecValue(await resolve([document]));

    expect(listProgramNames(resolved)).toEqual(['http']);
    expect(resolved.provedWith).toEqual(specCompiler);
  });

  it('names each newer version it passed over with its reason', async () =>
  {
    const resolved = getSpecValue(
      await resolve([buildDocument('acme__http', [
        { version: '1.0.0' },
        { version: '1.1.0', platform: 'pending' },
        { version: '1.2.0', hoursAgo: 1 },
      ])]),
    );

    expect(resolved.version.version).toBe('1.0.0');
    expect(resolved.programSet).toBeNull();
    expect(resolved.passedOver).toMatchObject([
      { version: '1.2.0', reason: { kind: 'too-young' } },
      { version: '1.1.0', reason: { kind: 'not-accepted', state: 'pending' } },
    ]);
  });

  it('takes the named version and no newer one, a prerelease too', async () =>
  {
    const documents = [
      buildDocument('acme__http', [{ version: '1.0.0-rc.1' }, { version: '1.0.0' }, { version: '1.1.0' }]),
    ];

    expect(getSpecValue(await resolve(documents, '1.0.0')).version.version).toBe('1.0.0');
    expect(getSpecValue(await resolve(documents, '1.0.0-rc.1')).version.version).toBe('1.0.0-rc.1');
    expect(getSpecValue(await resolve(documents)).version.version).toBe('1.1.0');
  });

  it('takes the newest accepted versions whatever their age where the caller lifts it, and names the young ones', async () =>
  {
    const documents = [httpDocument, buildJsonDocument({ hoursAgo: 1 }), textDocument];
    const waited = getSpecValue(await resolve(documents));
    const lifted = getSpecValue(
      await resolveWithFix({
        documents: documents,
        version: null,
        otherVersionFix: null,
        context: { young: { kind: 'take' } },
      }),
    );

    expect(listDependencyTexts(waited)).toEqual(['json@1.0.0', 'text@1.0.0']);
    expect(waited.youngVersions).toEqual([]);
    expect(listDependencyTexts(lifted)).toEqual(['json@1.1.0', 'text@1.0.0']);
    expect(lifted.youngVersions).toMatchObject([
      { name: 'json', version: '1.1.0', publishedAt: '2026-05-31T23:00:00.000Z', reason: { kind: 'too-young' } },
    ]);
  });

  it('takes a yanked version below the package only where no other one fits, for a caller that takes them', async () =>
  {
    const yanked: Partial<SpecAgedVersion> = { yank: buildYank('Corrupts the cache.') };
    const resolveTakingYanked = async (older: Partial<SpecAgedVersion>): Promise<string[]> =>
    {
      const resolved = await resolveWithFix({
        documents: [httpDocument, buildJsonDocument(yanked, older), textDocument],
        version: '1.2.0',
        otherVersionFix: null,
        context: { yanked: 'take' },
      });

      return listDependencyTexts(getSpecValue(resolved));
    };

    expect(await resolveTakingYanked({})).toEqual(['json@1.0.0', 'text@1.0.0']);
    expect(await resolveTakingYanked({ platform: 'refused' })).toEqual(['json@1.1.0', 'text@1.0.0']);
  });

  it('counts the age as met for exactly the versions the machine keeps, which stay young ones', async () =>
  {
    const resolved = getSpecValue(
      await resolveWithFix({
        documents: [buildDocument('acme__http', [
          { version: '1.0.0' },
          { version: '1.1.0', hoursAgo: 2 },
          { version: '1.2.0', hoursAgo: 1 },
        ])],
        version: null,
        otherVersionFix: null,
        context: { ageMetVersions: { [packageNameSchema.parse('acme__http')]: versionSchema.parse('1.1.0') } },
      }),
    );

    expect(resolved.version.version).toBe('1.1.0');
    expect(resolved.passedOver).toMatchObject([{ version: '1.2.0', reason: { kind: 'too-young' } }]);
    expect(resolved.youngVersions).toMatchObject([{ name: 'acme__http', version: '1.1.0' }]);
  });

  it.each<{ title: string; newer: Partial<SpecAgedVersion>; }>([
    { title: 'yanked', newer: { hoursAgo: 1, yank: buildYank('Broken.') } },
    { title: 'refused by the platform', newer: { hoursAgo: 1, platform: 'refused' } },
    { title: 'not checked yet', newer: { hoursAgo: 1, platform: 'pending' } },
    { title: 'unpublished', newer: { hoursAgo: 1, state: 'unpublished' } },
  ])('lifts the age alone, so a young version that is $title stays out', async (example) =>
  {
    const resolved = getSpecValue(
      await resolveWithFix({
        documents: [buildDocument('acme__http', [{ version: '1.0.0' }, { version: '1.1.0', ...example.newer }])],
        version: null,
        otherVersionFix: null,
        context: { young: { kind: 'take' } },
      }),
    );

    expect(resolved.version.version).toBe('1.0.0');
  });

  it('passes the error of a document on that does not load', async () =>
  {
    const error = getSpecError(await resolve([]));

    expect(error).toEqual({
      code: 'not-found',
      message: 'There is no acme__http.',
      fix: 'Check it.',
    });
    expect(isVersionRefusalError(error)).toBe(false);
  });
});

const OTHER_VERSION_FIX =
  'Name another version, or none to take the newest one that fits; `bell info @acme/http` lists them.';

describe('resolvePublishedPackage where nothing is taken', () =>
{
  it.each<{ title: string; versions: SpecAgedVersion[]; version: string | null; error: BellError; }>([
    {
      title: 'a named version the registry does not list',
      versions: [{ version: '1.0.0' }],
      version: '1.2.0',
      error: {
        code: 'version-unsatisfied',
        message: 'The registry lists no version 1.2.0 of @acme/http.',
        fix: OTHER_VERSION_FIX,
      },
    },
    {
      title: 'a named version that was unpublished',
      versions: [{ version: '1.0.0' }, { version: '1.2.0', state: 'unpublished' }],
      version: '1.2.0',
      error: {
        code: 'version-unsatisfied',
        message: '@acme/http 1.2.0 was unpublished, so bell takes it no more.',
        fix: OTHER_VERSION_FIX,
      },
    },
    {
      title: 'a package without a published version',
      versions: [{ version: '1.2.0', state: 'unpublished' }],
      version: null,
      error: {
        code: 'version-unsatisfied',
        message: '@acme/http has no published version.',
        fix: 'Take another package, or ask the owner of @acme/http to publish a version.',
      },
    },
    {
      title: 'a package of prereleases alone',
      versions: [{ version: '1.0.0-rc.1' }, { version: '1.0.0-rc.2' }],
      version: null,
      error: {
        code: 'version-unsatisfied',
        message:
          'Every published version of @acme/http is a prerelease, and bell takes a prerelease only where its version is named.',
        fix: 'Name the version to take, such as @acme/http@1.0.0-rc.2.',
      },
    },
    {
      title: 'a named version that is yanked, with its message on one line',
      versions: [{ version: '1.0.0' }, { version: '1.2.0', yank: buildYank('Corrupts\n\u202ethe cache.') }],
      version: '1.2.0',
      error: {
        code: 'version-yanked',
        message:
          '@acme/http 1.2.0 is yanked ("Corrupts the cache."). A publisher yanks a version that should not be used, so bell does not take it.',
        fix: OTHER_VERSION_FIX,
      },
    },
    {
      title: 'a package whose versions are all yanked',
      versions: [{ version: '1.0.0', yank: buildYank('Old.') }, { version: '1.2.0', yank: buildYank('Broken.') }],
      version: null,
      error: {
        code: 'version-yanked',
        message:
          'Every published version of @acme/http is yanked: 1.2.0 ("Broken."), 1.0.0 ("Old."). A publisher yanks a version that should not be used, so bell does not take it.',
        fix: 'Run the command again once there is a version that is not yanked; `bell info @acme/http` lists them.',
      },
    },
    {
      title: 'a named version the platform has not accepted',
      versions: [{ version: '1.0.0' }, { version: '1.2.0', platform: 'refused' }],
      version: '1.2.0',
      error: {
        code: 'version-not-accepted',
        message:
          '@acme/http 1.2.0 is held back: the platform refused its proof. bell takes only a version the platform proved.',
        fix: OTHER_VERSION_FIX,
      },
    },
    {
      title: 'a package without an accepted version, and a prerelease beside it',
      versions: [
        { version: '1.0.0', yank: buildYank('Old.') },
        { version: '1.1.0', platform: 'refused' },
        { version: '1.2.0', platform: 'pending' },
        { version: '2.0.0-rc.1' },
      ],
      version: null,
      error: {
        code: 'version-not-accepted',
        message:
          'Every published version of @acme/http but its prereleases is held back: 1.2.0 (its check at the platform still runs), 1.1.0 (the platform refused its proof). bell takes only a version the platform proved.',
        fix:
          'Run the command again once the platform proved a version; `bell info @acme/http` shows the check of each.',
      },
    },
    {
      title: 'a named version that is too young',
      versions: [{ version: '1.0.0' }, { version: '1.2.0', hoursAgo: 60 }],
      version: '1.2.0',
      error: {
        code: 'release-age-unmet',
        message:
          '@acme/http 1.2.0 is held back: proved, but younger than the minimum release age until 2026-06-01T12:00:00.000Z, in 12 hours. bell takes no version younger than 72 hours.',
        fix: `Run the command again after 2026-06-01T12:00:00.000Z, in 12 hours. ${OTHER_VERSION_FIX}`,
      },
    },
    {
      title: 'a package whose versions are all too young, with the end of the first wait',
      versions: [{ version: '1.0.0', hoursAgo: 60 }, { version: '1.1.0', hoursAgo: 48 }],
      version: null,
      error: {
        code: 'release-age-unmet',
        message:
          'Every published version of @acme/http is held back: 1.1.0 (proved, but younger than the minimum release age until 2026-06-02T00:00:00.000Z, in 24 hours), 1.0.0 (proved, but younger than the minimum release age until 2026-06-01T12:00:00.000Z, in 12 hours). bell takes no version younger than 72 hours.',
        fix: 'Run the command again after 2026-06-01T12:00:00.000Z, in 12 hours.',
      },
    },
  ])('says why for $title', async (example) =>
  {
    const error = getSpecError(await resolve([buildDocument('acme__http', example.versions)], example.version));

    expect(error).toEqual(example.error);
    expect(isVersionRefusalError(error)).toBe(true);
  });

  it.each([
    {
      title: 'a named version that is too young',
      versions: [{ version: '1.2.0', hoursAgo: 60 }],
      version: '1.2.0',
      fix: 'Run the command again after 2026-06-01T12:00:00.000Z, in 12 hours. Take another way.',
    },
    {
      title: 'a package of prereleases alone',
      versions: [{ version: '1.0.0-rc.1' }],
      version: null,
      fix: 'Take another way.',
    },
  ])('sends the person to another version as the command says for $title', async (example) =>
  {
    const error = getSpecError(
      await resolveWithFix({
        documents: [buildDocument('acme__http', example.versions)],
        version: example.version,
        otherVersionFix: 'Take another way.',
      }),
    );

    expect(error.fix).toBe(example.fix);
  });

  const CONFLICT_START = 'bell can take no version of @acme/http. ';
  const CALL = '`bell x --allow-young @acme/http`';
  const offer: CandidateContext['young'] = { kind: 'offer', callText: CALL };

  it.each<{
    title: string;
    older: Partial<SpecAgedVersion>;
    olderText: string;
    version: string | null;
    young: CandidateContext['young'];
    start: string;
    fix: string;
  }>([
    {
      title: 'the wait and another version where a named version waits for a package below it',
      older: { hoursAgo: 60 },
      olderText: 'proved, but younger than the minimum release age until 2026-06-01T12:00:00.000Z, in 12 hours',
      version: '1.2.0',
      young: { kind: 'wait' },
      start: '',
      fix: `Run the command again after 2026-06-01T12:00:00.000Z, in 12 hours. ${OTHER_VERSION_FIX}`,
    },
    {
      title: 'the wait and the call where the newest version waits for a package below it',
      older: { hoursAgo: 60 },
      olderText: 'proved, but younger than the minimum release age until 2026-06-01T12:00:00.000Z, in 12 hours',
      version: null,
      young: offer,
      start: CONFLICT_START,
      fix: `Run the command again after 2026-06-01T12:00:00.000Z, in 12 hours. Or do not wait: run ${CALL}.`,
    },
    {
      title: 'another version alone where no wait helps the named one',
      older: { platform: 'refused' },
      olderText: 'the platform refused its proof',
      version: '1.2.0',
      young: offer,
      start: '',
      fix: OTHER_VERSION_FIX,
    },
    {
      title: 'a change at the registry where no wait helps any',
      older: { platform: 'refused' },
      olderText: 'the platform refused its proof',
      version: null,
      young: offer,
      start: CONFLICT_START,
      fix:
        'Run the command again later: a new version of @acme/http, or a new check of this one, can bring a set that fits.',
    },
  ])('names what is held back where no combination is left, and $title', async (example) =>
  {
    const error = getSpecError(
      await resolveWithFix({
        documents: [httpDocument, buildJsonDocument({ yank: buildYank('Broken.') }, example.older), textDocument],
        version: example.version,
        otherVersionFix: null,
        context: { young: example.young },
      }),
    );

    expect(error).toEqual({
      code: 'resolution-conflict',
      message:
        `${example.start}The platform proved @acme/http 1.2.0 only together with exact versions of the packages below it, and none of these sets fits now. Held back: json 1.1.0 (yanked), json 1.0.0 (${example.olderText}).`,
      fix: example.fix,
    });
  });

  // Each version stands with json of the same version, which came out at a time of its own.
  const buildYoungDocuments = (params: {
    http: Record<string, number>;
    json: Record<string, Partial<SpecAgedVersion>>;
  }): PackageDocument[] =>
  {
    return [
      buildDocument(
        'acme__http',
        Object.entries(params.http).map(([version, hoursAgo]) =>
        {
          return {
            version: version,
            hoursAgo: hoursAgo,
            dependencies: { json: version },
            platform: [buildSpecAcceptedCheck([{ json: version }])],
          };
        }),
      ),
      buildDocument('json', Object.entries(params.json).map(([version, fields]) => ({ version: version, ...fields }))),
    ];
  };

  it.each<{
    title: string;
    http: Record<string, number>;
    json: Record<string, Partial<SpecAgedVersion>>;
    version: string | null;
    fix: string;
  }>([
    {
      title: 'the end of a younger package below the named version, which is later than its own',
      http: { '1.2.0': 60 },
      json: { '1.2.0': { hoursAgo: 48 } },
      version: '1.2.0',
      fix:
        `Run the command again after 2026-06-02T00:00:00.000Z, in 24 hours. Or do not wait: run ${CALL}. ${OTHER_VERSION_FIX}`,
    },
    {
      title: 'the end of the first version with what is below it',
      http: { '1.0.0': 60, '1.2.0': 36 },
      json: { '1.0.0': { hoursAgo: 48 }, '1.2.0': {} },
      version: null,
      fix: `Run the command again after 2026-06-02T00:00:00.000Z, in 24 hours. Or do not wait: run ${CALL}.`,
    },
    {
      title: 'the end of the newest version where the first one waits longer for what is below it',
      http: { '1.0.0': 60, '1.2.0': 48 },
      json: { '1.0.0': { hoursAgo: 1 }, '1.2.0': {} },
      version: null,
      fix: `Run the command again after 2026-06-02T00:00:00.000Z, in 24 hours. Or do not wait: run ${CALL}.`,
    },
    {
      title: 'the end of the version alone, without the call, where the one below it is yanked',
      http: { '1.2.0': 60 },
      json: { '1.2.0': { yank: buildYank('Broken.') } },
      version: '1.2.0',
      fix: `Run the command again after 2026-06-01T12:00:00.000Z, in 12 hours. ${OTHER_VERSION_FIX}`,
    },
  ])('names $title', async (example) =>
  {
    const error = getSpecError(
      await resolveWithFix({
        documents: buildYoungDocuments(example),
        version: example.version,
        otherVersionFix: null,
        context: { young: offer },
      }),
    );

    expect(error).toMatchObject({ code: 'release-age-unmet', fix: example.fix });
  });

  it('names nothing as held back where the accepted combinations contradict each other alone', async () =>
  {
    const error = getSpecError(
      await resolve([
        httpDocument,
        buildJsonDocument(
          { platform: [buildSpecAcceptedCheck([{ text: '1.1.0' }])] },
          { platform: [buildSpecAcceptedCheck([{ text: '1.1.0' }])] },
        ),
        buildDocument('text', [{ version: '1.0.0' }, { version: '1.1.0' }]),
      ], '1.2.0'),
    );

    expect(error.code).toBe('resolution-conflict');
    expect(error.message).toBe(
      'The platform proved @acme/http 1.2.0 only together with exact versions of the packages below it, and none of these sets fits now.',
    );
  });

  it('claims no conflict where the search gave up', async () =>
  {
    const contradicting = Object.entries(buildContradictingDependencies(20));
    const dependencies = Object.fromEntries(contradicting.map(([name]) => [name, '*']));
    const error = getSpecError(
      await resolve([
        buildDocument('acme__http', [{ version: '1.0.0', dependencies: dependencies }]),
        ...contradicting.map(([name, versions]) =>
        {
          return buildDocument(
            name,
            Object.entries(versions).map(([version, dependencies]) =>
            {
              return { version: version, dependencies: dependencies };
            }),
          );
        }),
      ]),
    );

    expect(error).toEqual({
      code: 'resolution-gave-up',
      message:
        'The search for versions below @acme/http that fit together gave up after 20,000 versions. It found none, and it did not prove that there are none.',
      fix: 'Name another version of @acme/http; `bell info @acme/http` lists them.',
    });
  }, 30_000);

  it('speaks of no project in any of its texts', async () =>
  {
    const errors = await Promise.all([
      resolve([httpDocument, buildJsonDocument({ yank: buildYank('Broken.') }, { platform: 'refused' }), textDocument]),
      resolve([buildDocument('acme__http', [{ version: '1.2.0', platform: 'pending' }])], '1.2.0'),
      resolve([buildDocument('acme__http', [{ version: '1.2.0', hoursAgo: 1 }])]),
      ...[
        [buildDocument('acme__http', [{ version: '1.2.0', hoursAgo: 1 }])],
        [httpDocument, buildJsonDocument({ hoursAgo: 1 }, { hoursAgo: 1 }), textDocument],
      ].flatMap((documents) =>
      {
        return [null, '1.2.0'].map((version) =>
        {
          return resolveWithFix({
            documents: documents,
            version: version,
            otherVersionFix: null,
            context: { young: offer },
          });
        });
      }),
    ]);

    for (const { message, fix } of errors.map(getSpecError))
    {
      expect(`${message} ${fix}`).not.toMatch(/rattlebell\.json|project|\brange|overrid|bell add|--unsafe/u);
    }
  });
});
