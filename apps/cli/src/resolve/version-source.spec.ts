import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { SpecPackageCheck, SpecPackageVersionParams } from '@rattlebell/contract/package-document.fixtures';

import { packageNameSchema } from '@rattlebell/contract/names';
import {
  buildSpecAcceptedCheck,
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  specCompiler,
  specOtherCompiler,
} from '@rattlebell/contract/package-document.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';

import type { VersionSource } from './version-source.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildSpecIntegrity } from '../testing/package-documents.ts';
import { findNewestReadableVersion, loadVersionSource } from './version-source.ts';

type SpecVersion = Omit<SpecPackageVersionParams, 'name' | 'integrity'>;

const specYank = { yankedAt: '2026-01-02T00:00:00.000Z', message: 'It leaks.' };

const buildSpecDocument = (name: string, versions: SpecVersion[]): PackageDocument =>
{
  return buildSpecPackageDocumentFromVersions({
    name: name,
    versions: versions.map((version) =>
    {
      return buildSpecPackageVersion({
        ...version,
        name: name,
        integrity: buildSpecIntegrity(name, version.version),
      });
    }),
  });
};

const buildSpecLocked = (name: string, version: string): VersionSource['root'] =>
{
  return {
    name: packageNameSchema.parse(name),
    version: versionSchema.parse(version),
    integrity: buildSpecIntegrity(name, version),
  };
};

describe('findNewestReadableVersion', () =>
{
  it.each<{ title: string; versions: SpecVersion[]; newest: string; }>([
    {
      title: 'the newest accepted one, below a newer one that is refused or still waits for its check',
      versions: [
        { version: '1.0.0' },
        { version: '1.1.0' },
        { version: '1.2.0', platform: 'refused' },
        { version: '1.3.0', platform: 'pending' },
      ],
      newest: '1.1.0',
    },
    {
      title: 'one an older compiler accepted and the newest refused',
      versions: [
        { version: '1.0.0' },
        {
          version: '1.1.0',
          platform: [
            { compiler: specCompiler, state: 'refused' },
            buildSpecAcceptedCheck([{}], specOtherCompiler),
          ],
        },
      ],
      newest: '1.1.0',
    },
    {
      title: 'none that is yanked or unpublished',
      versions: [
        { version: '1.0.0' },
        { version: '1.1.0', yank: specYank },
        { version: '1.2.0', state: 'unpublished' },
      ],
      newest: '1.0.0',
    },
    {
      title: 'the newest of the rest while the platform accepted none it can take',
      versions: [
        { version: '1.0.0', platform: 'refused' },
        { version: '1.1.0', platform: 'not-checked' },
        { version: '1.2.0', yank: specYank },
      ],
      newest: '1.1.0',
    },
  ])('takes $title', ({ versions, newest }) =>
  {
    expect(getSpecValue(findNewestReadableVersion(buildSpecDocument('acme__http', versions))).version).toBe(newest);
  });

  it('names a yanked version where nothing else is left to read', () =>
  {
    const document = buildSpecDocument('acme__http', [
      { version: '1.0.0', yank: specYank },
      { version: '1.1.0', yank: specYank },
      { version: '1.2.0', state: 'unpublished' },
    ]);

    expect(getSpecError(findNewestReadableVersion(document))).toEqual({
      code: 'version-unsatisfied',
      message: '@acme/http has no version that is neither yanked nor unpublished, so none counts as its newest one.',
      fix: 'Name the version to read, such as @acme/http@1.1.0, which is yanked.',
    });
  });

  it('sends nobody to a version of a package that has none left', () =>
  {
    const document = buildSpecDocument('acme__http', [{ version: '1.0.0', state: 'unpublished' }]);

    expect(getSpecError(findNewestReadableVersion(document))).toMatchObject({
      code: 'version-unsatisfied',
      fix: 'Name another package; `bell info @acme/http` shows what became of the versions of this one.',
    });
  });
});

describe('loadVersionSource', () =>
{
  const loadHttp = (
    http: Omit<SpecVersion, 'version'>,
    below: Record<string, SpecVersion[]> = {},
  ): Promise<BellResult<VersionSource>> =>
  {
    const documents = [
      buildSpecDocument('acme__http', [{ ...http, version: '1.2.0' }]),
      ...Object.entries(below).map(([name, versions]) => buildSpecDocument(name, versions)),
    ];

    return loadVersionSource({
      name: packageNameSchema.parse('acme__http'),
      version: versionSchema.parse('1.2.0'),
      loadDocument: (name) =>
      {
        const document = documents.find((candidate) => candidate.name === name);

        return Promise.resolve(
          document === undefined
            ? { success: false, error: { code: 'not-found', message: `No package ${name}.`, fix: 'Name another.' } }
            : { success: true, value: document },
        );
      },
    });
  };

  const jsonDependency = { json: '^1.0.0' };

  it('takes every package of the combination, by name, yanked ones included', async () =>
  {
    const source = await loadHttp(
      {
        dependencies: jsonDependency,
        yank: specYank,
        platform: [buildSpecAcceptedCheck([{ text: '2.0.0', json: '1.0.0' }])],
      },
      { json: [{ version: '1.0.0', yank: specYank }, { version: '1.1.0' }], text: [{ version: '2.0.0' }] },
    );

    expect(getSpecValue(source)).toEqual({
      root: buildSpecLocked('acme__http', '1.2.0'),
      dependencies: [buildSpecLocked('json', '1.0.0'), buildSpecLocked('text', '2.0.0')],
      provedWith: specCompiler,
    });
  });

  it.each<{ title: string; platform: SpecPackageCheck[]; json: string; provedWith: typeof specCompiler; }>([
    {
      title: 'the newest compiler that accepted the version first, however the registry lists them',
      platform: [
        buildSpecAcceptedCheck([{ json: '1.0.0' }], specOtherCompiler),
        buildSpecAcceptedCheck([{ json: '1.1.0' }]),
      ],
      json: '1.1.0',
      provedWith: specCompiler,
    },
    {
      title: 'an older compiler where the newest refused the version',
      platform: [
        { compiler: specCompiler, state: 'refused' },
        buildSpecAcceptedCheck([{ json: '1.0.0' }], specOtherCompiler),
      ],
      json: '1.0.0',
      provedWith: specOtherCompiler,
    },
    {
      title: 'an older compiler where the registry holds no combination of the newest',
      platform: [buildSpecAcceptedCheck([]), buildSpecAcceptedCheck([{ json: '1.0.0' }], specOtherCompiler)],
      json: '1.0.0',
      provedWith: specOtherCompiler,
    },
    {
      title: 'the next combination of the same compiler where the first holds an unpublished version',
      platform: [
        buildSpecAcceptedCheck([{ json: '1.2.0' }, { json: '1.1.0' }]),
        buildSpecAcceptedCheck([{ json: '1.0.0' }], specOtherCompiler),
      ],
      json: '1.1.0',
      provedWith: specCompiler,
    },
    {
      title: 'an older compiler where each combination of the newest holds an unpublished version',
      platform: [
        buildSpecAcceptedCheck([{ json: '1.2.0' }]),
        buildSpecAcceptedCheck([{ json: '1.0.0' }], specOtherCompiler),
      ],
      json: '1.0.0',
      provedWith: specOtherCompiler,
    },
  ])('reads with $title', async ({ platform, json, provedWith }) =>
  {
    const source = await loadHttp({ dependencies: jsonDependency, platform: platform }, {
      json: [{ version: '1.0.0' }, { version: '1.1.0' }, { version: '1.2.0', state: 'unpublished' }],
    });

    expect(getSpecValue(source)).toMatchObject({
      dependencies: [buildSpecLocked('json', json)],
      provedWith: provedWith,
    });
  });

  it.each<{ title: string; platform: SpecPackageCheck[]; provedWith: typeof specCompiler | null; }>([
    { title: 'that no check accepted', platform: [{ compiler: specCompiler, state: 'pending' }], provedWith: null },
    {
      title: 'of an old check without combinations, with the newest compiler that accepted it',
      platform: [buildSpecAcceptedCheck([{}], specOtherCompiler), buildSpecAcceptedCheck([])],
      provedWith: specCompiler,
    },
  ])('reads a version without dependencies $title', async ({ platform, provedWith }) =>
  {
    expect(getSpecValue(await loadHttp({ platform: platform }))).toEqual({
      root: buildSpecLocked('acme__http', '1.2.0'),
      dependencies: [],
      provedWith: provedWith,
    });
  });

  it.each<{ title: string; platform: SpecPackageCheck[]; }>([
    { title: 'whose check still runs', platform: [{ compiler: specCompiler, state: 'pending' }] },
    { title: 'the platform refused', platform: [{ compiler: specCompiler, state: 'refused' }] },
    { title: 'accepted with combinations nobody knows', platform: [buildSpecAcceptedCheck([])] },
  ])('does not guess the versions below a version $title', async ({ platform }) =>
  {
    const source = await loadHttp({ dependencies: jsonDependency, platform: platform }, {
      json: [{ version: '1.0.0' }],
    });

    expect(getSpecError(source)).toEqual({
      code: 'version-not-accepted',
      message:
        'The registry names no versions of the packages below @acme/http 1.2.0 that the platform accepted it with, so nothing says which ones it compiles with.',
      fix: 'Name another version; `bell info @acme/http` lists them with their checks.',
    });
  });

  it('names each version that is gone where every combination holds one', async () =>
  {
    const source = await loadHttp(
      {
        dependencies: jsonDependency,
        platform: [buildSpecAcceptedCheck([
          { json: '1.0.0', text: '1.0.0' },
          { json: '1.0.0', text: '2.0.0' },
          { json: '1.1.0', text: '3.0.0' },
        ])],
      },
      {
        json: [{ version: '1.0.0', state: 'unpublished' }, { version: '1.1.0' }],
        text: [{ version: '1.0.0' }, { version: '2.0.0' }],
      },
    );

    expect(getSpecError(source)).toEqual({
      code: 'resolution-conflict',
      message:
        'The platform accepted @acme/http 1.2.0 only together with exact versions of the packages below it, and each of these sets has one the registry no longer holds: json 1.0.0, text 3.0.0.',
      fix: 'Name another version; `bell info @acme/http` lists them with their checks.',
    });
  });

  it('refuses a version that was unpublished, and one the registry never listed', async () =>
  {
    const unpublished = getSpecError(await loadHttp({ state: 'unpublished' }));
    const unlisted = getSpecError(
      await loadVersionSource({
        name: packageNameSchema.parse('acme__http'),
        version: versionSchema.parse('9.0.0'),
        loadDocument: () =>
        {
          return Promise.resolve({ success: true, value: buildSpecDocument('acme__http', [{ version: '1.2.0' }]) });
        },
      }),
    );

    expect([unpublished.code, unlisted.code]).toEqual(['version-unsatisfied', 'version-unsatisfied']);
    expect(unpublished.message).toContain('@acme/http 1.2.0 was unpublished');
    expect(unlisted.message).toBe('The registry lists no version 9.0.0 of @acme/http.');
  });

  it('passes on the error of a document below', async () =>
  {
    const source = await loadHttp({
      dependencies: jsonDependency,
      platform: [buildSpecAcceptedCheck([{ json: '1.0.0' }])],
    });

    expect(getSpecError(source).message).toBe('No package json.');
  });
});
