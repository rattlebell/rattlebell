import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import type { SpecAgedVersion } from '../../testing/package-documents.ts';
import type { FoundPackage } from './bisect-result.ts';
import type { SpecBisect } from './bisect.fixtures.ts';
import type { Restore } from './restore.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import { getSpecError, getSpecValue } from '../../testing/bell-result.ts';
import { buildSpecBisectInputs, specDocumentError } from './bisect.fixtures.ts';
import { loadRestore } from './restore.ts';

type RestoreFixture = Omit<SpecBisect, 'earlier'> & {
  registry?: string;
};

// Such as json 1.0.0, for a package whose first bad version is the locked one.
const buildFoundPackage = (fixture: RestoreFixture, text: string): FoundPackage =>
{
  const [name = '', lastGoodVersion] = text.split(' ');

  return {
    name: packageNameSchema.parse(name),
    lastGoodVersion: versionSchema.parse(lastGoodVersion),
    firstBadVersion: versionSchema.parse(fixture.current[name]),
  };
};

// Each change as the texts of its packages.
const load = (
  fixture: RestoreFixture,
  ...changes: [[string, ...string[]], ...[string, ...string[]][]]
): Promise<BellResult<Restore>> =>
{
  const buildChange = ([first, ...further]: [string, ...string[]]): { packages: [FoundPackage, ...FoundPackage[]]; } =>
  {
    return {
      packages: [buildFoundPackage(fixture, first), ...further.map((text) => buildFoundPackage(fixture, text))],
    };
  };
  const [first, ...further] = changes;

  return loadRestore({
    inputs: buildSpecBisectInputs({ ...fixture, earlier: {} }),
    culprits: [buildChange(first), ...further.map(buildChange)],
    registry: fixture.registry ?? null,
  });
};

const listVersions = (...versions: string[]): SpecAgedVersion[] =>
{
  return versions.map((version) => ({ version: version }));
};

const yankedVersion: SpecAgedVersion = {
  version: '1.0.0',
  yank: { message: 'Broken.', yankedAt: '2026-05-20T00:00:00.000Z' },
};

const jsonAndYaml: RestoreFixture = {
  project: { dependencies: { json: '*', yaml: '*' } },
  packages: { json: listVersions('1.0.0', '1.1.0', '2.0.0'), yaml: listVersions('1.0.0', '2.0.0') },
  current: { json: '2.0.0', yaml: '2.0.0' },
};

// http 2.0.0 takes the newer json alone, and both older ones take either.
const httpWithJson: RestoreFixture = {
  project: { dependencies: { http: '*', json: '*' } },
  packages: {
    http: [
      { version: '1.0.0', dependencies: { json: '*' } },
      { version: '1.5.0', dependencies: { json: '*' } },
      { version: '2.0.0', dependencies: { json: '^2.0.0' } },
    ],
    json: listVersions('1.0.0', '2.0.0'),
  },
  current: { http: '2.0.0', json: '2.0.0' },
};

describe('loadRestore', () =>
{
  it('brings a direct dependency back with one exact version', async () =>
  {
    expect(getSpecValue(await load(jsonAndYaml, ['json 1.1.0']))).toEqual({
      kind: 'command',
      command: 'bell add json@1.1.0',
      addsDependencies: [],
      movesAlong: [],
    });
  });

  it('names the package below another one that the call makes a direct dependency', async () =>
  {
    const restore = await load({
      ...httpWithJson,
      project: { dependencies: { http: '*' } },
      packages: { ...httpWithJson.packages, http: [{ version: '2.0.0', dependencies: { json: '*' } }] },
    }, ['json 1.0.0']);

    expect(getSpecValue(restore)).toMatchObject({ command: 'bell add json@1.0.0', addsDependencies: ['json'] });
  });

  it('names what moves along', async () =>
  {
    expect(getSpecValue(await load(httpWithJson, ['json 1.0.0']))).toMatchObject({
      command: 'bell add json@1.0.0',
      movesAlong: [{ kind: 'moved', name: 'http', leftVersion: '2.0.0', tookVersion: '1.5.0' }],
    });
  });

  it('keeps a package in its list, and names the registry', async () =>
  {
    const restore = await load({
      ...jsonAndYaml,
      project: { dependencies: { yaml: '*' }, unsafeDependencies: { json: '*' } },
      registry: 'https://registry.example.com',
    }, ['json 1.0.0']);

    expect(getSpecValue(restore)).toMatchObject({
      command: 'bell add --registry https://registry.example.com json@1.0.0 --unsafe',
    });
  });

  it('moves a package of failedProofDependencies to dependencies, whose flag takes no proved version', async () =>
  {
    const restore = await load({
      ...jsonAndYaml,
      project: { dependencies: { yaml: '*' }, failedProofDependencies: { json: '2.0.0' } },
    }, ['json 1.0.0']);

    expect(getSpecValue(restore)).toMatchObject({ command: 'bell add json@1.0.0', addsDependencies: [] });
  });

  it('takes the call for a partner where the one for the first change does not stand', async () =>
  {
    const restore = await load(
      {
        ...jsonAndYaml,
        packages: { ...jsonAndYaml.packages, json: [yankedVersion, { version: '2.0.0' }] },
      },
      ['json 1.0.0'],
      ['yaml 1.0.0'],
    );

    expect(getSpecValue(restore)).toMatchObject({ command: 'bell add yaml@1.0.0' });
  });

  it('tries the packages the project lists itself first, over all changes', async () =>
  {
    const restore = await load(
      {
        ...jsonAndYaml,
        project: { dependencies: { api: '*', yaml: '*' } },
        packages: { ...jsonAndYaml.packages, api: [{ version: '1.0.0', dependencies: { json: '*' } }] },
        current: { ...jsonAndYaml.current, api: '1.0.0' },
      },
      ['json 1.0.0'],
      ['yaml 1.0.0'],
    );

    expect(getSpecValue(restore)).toMatchObject({ command: 'bell add yaml@1.0.0', addsDependencies: [] });
  });

  it('names the listed one of packages that fit together, also where it is the second', async () =>
  {
    const restore = await load({
      project: { dependencies: { http: '*' } },
      packages: {
        http: [
          { version: '1.0.0', dependencies: { json: '^1.0.0' } },
          { version: '2.0.0', dependencies: { json: '^2.0.0' } },
        ],
        json: listVersions('1.0.0', '2.0.0'),
      },
      current: { http: '2.0.0', json: '2.0.0' },
    }, ['json 1.0.0', 'http 1.0.0']);

    expect(getSpecValue(restore)).toEqual({
      kind: 'command',
      command: 'bell add http@1.0.0',
      addsDependencies: [],
      movesAlong: [{ kind: 'moved', name: 'json', leftVersion: '2.0.0', tookVersion: '1.0.0' }],
    });
  });

  it('names all packages of a change where no single one brings it back', async () =>
  {
    const listed = await load(httpWithJson, ['json 1.0.0', 'http 1.0.0']);
    const below = await load({
      ...httpWithJson,
      project: { dependencies: { api: '*' } },
      packages: { ...httpWithJson.packages, api: [{ version: '1.0.0', dependencies: { http: '*' } }] },
      current: { ...httpWithJson.current, api: '1.0.0' },
    }, ['json 1.0.0', 'http 1.0.0']);

    expect(getSpecValue(listed)).toMatchObject({
      command: 'bell add json@1.0.0 http@1.0.0',
      addsDependencies: [],
      movesAlong: [],
    });
    expect(getSpecValue(below)).toMatchObject({ addsDependencies: ['json', 'http'], movesAlong: [] });
  });

  it.each<{ title: string; fixture: RestoreFixture; change: [string, ...string[]]; refusal: object; }>([
    {
      title: 'a yanked version',
      fixture: { ...jsonAndYaml, packages: { ...jsonAndYaml.packages, json: [yankedVersion, { version: '2.0.0' }] } },
      change: ['json 1.0.0'],
      refusal: { kind: 'yanked' },
    },
    {
      title: 'a version another package keeps out',
      fixture: {
        ...httpWithJson,
        packages: { ...httpWithJson.packages, http: [{ version: '2.0.0', dependencies: { json: '^2.0.0' } }] },
      },
      change: ['json 1.0.0'],
      refusal: { kind: 'no-graph' },
    },
    {
      title: 'an override that holds in place of the exact range',
      fixture: { ...jsonAndYaml, project: { ...jsonAndYaml.project, overrides: { json: '^2.0.0' } } },
      change: ['json 1.0.0'],
      refusal: { kind: 'no-graph' },
    },
    {
      title: 'packages of two lists that only one call for both would bring back',
      fixture: { ...httpWithJson, project: { dependencies: { http: '*' }, unsafeDependencies: { json: '*' } } },
      change: ['json 1.0.0', 'http 1.0.0'],
      refusal: { kind: 'no-graph' },
    },
  ])('finds no way back for $title', async ({ fixture, change, refusal }) =>
  {
    expect(getSpecValue(await load(fixture, change))).toEqual({ kind: 'none', refusal: refusal });
  });

  it('ends with the error of a search', async () =>
  {
    const restore = await load({ ...jsonAndYaml, packages: { json: listVersions('1.0.0', '2.0.0') } }, ['json 1.0.0']);

    expect(getSpecError(restore)).toEqual(specDocumentError);
  });
});
