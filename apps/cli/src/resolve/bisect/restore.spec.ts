import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import type { SpecAgedVersion } from '../../testing/package-documents.ts';
import type { SpecBisect } from './bisect.fixtures.ts';
import type { Restore } from './restore.ts';

import { getSpecError, getSpecValue } from '../../testing/bell-result.ts';
import { listSpecPackagesAtVersions } from '../../testing/dependency-commands.ts';
import { listSpecVersions, specDocumentError } from '../../testing/resolver-world.ts';
import {
  buildSpecApiBringingJson,
  buildSpecBisectInputs,
  refuseSpecNewestJson,
  refuseSpecNewestZlib,
  searchSpecBisect,
  specJsonComingBack,
  specZlibComingIn,
} from './bisect.fixtures.ts';
import { listRestoredChanges } from './found-culprits.ts';
import { loadRestore } from './restore.ts';

type RestoreFixture = Omit<SpecBisect, 'earlier'> & {
  registry?: string;
};

// Of the version of each package, by name.
type SpecRestoredChange = {
  culprits: Record<string, string>;
  // Those of the change beside the culprits.
  others?: Record<string, string>;
  broughtAlong?: Record<string, string>;
};

const loadSpecRestore = (fixture: RestoreFixture, changes: SpecRestoredChange[]): Promise<BellResult<Restore>> =>
{
  return loadRestore({
    inputs: buildSpecBisectInputs({ ...fixture, earlier: {} }),
    changes: changes.map(({ culprits, others = {}, broughtAlong = {} }) =>
    {
      return {
        culprits: listSpecPackagesAtVersions(culprits),
        packages: listSpecPackagesAtVersions({ ...culprits, ...others }),
        broughtAlong: listSpecPackagesAtVersions(broughtAlong),
      };
    }),
    registry: fixture.registry ?? null,
  });
};

const yankedVersion: SpecAgedVersion = {
  version: '1.0.0',
  yank: { message: 'Broken.', yankedAt: '2026-05-20T00:00:00.000Z' },
};

const jsonAndYaml: RestoreFixture = {
  project: { dependencies: { json: '*', yaml: '*' } },
  packages: { json: listSpecVersions('1.0.0', '1.1.0', '2.0.0'), yaml: listSpecVersions('1.0.0', '2.0.0') },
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
    json: listSpecVersions('1.0.0', '2.0.0'),
  },
  current: { http: '2.0.0', json: '2.0.0' },
};

describe('loadRestore', () =>
{
  it('brings a direct dependency back with one exact version', async () =>
  {
    expect(getSpecValue(await loadSpecRestore(jsonAndYaml, [{ culprits: { json: '1.1.0' } }]))).toEqual({
      kind: 'command',
      command: 'bell add json@1.1.0',
      addsDependencies: [],
      movesAlong: [],
    });
  });

  it('names the package below another one that the call makes a direct dependency', async () =>
  {
    const restore = await loadSpecRestore({
      ...httpWithJson,
      project: { dependencies: { http: '*' } },
      packages: { ...httpWithJson.packages, http: [{ version: '2.0.0', dependencies: { json: '*' } }] },
    }, [{ culprits: { json: '1.0.0' } }]);

    expect(getSpecValue(restore)).toMatchObject({ command: 'bell add json@1.0.0', addsDependencies: ['json'] });
  });

  it('names what moves along', async () =>
  {
    expect(getSpecValue(await loadSpecRestore(httpWithJson, [{ culprits: { json: '1.0.0' } }]))).toMatchObject({
      command: 'bell add json@1.0.0',
      movesAlong: [{ kind: 'moved', name: 'http', leftVersion: '2.0.0', tookVersion: '1.5.0' }],
    });
  });

  it('keeps a package in its list, and names the registry', async () =>
  {
    const restore = await loadSpecRestore({
      ...jsonAndYaml,
      project: { dependencies: { yaml: '*' }, unsafeDependencies: { json: '*' } },
      registry: 'https://registry.example.com',
    }, [{ culprits: { json: '1.0.0' } }]);

    expect(getSpecValue(restore)).toMatchObject({
      command: 'bell add --registry https://registry.example.com json@1.0.0 --unsafe',
    });
  });

  it('moves a package of failedProofDependencies to dependencies, whose flag takes no proved version', async () =>
  {
    const restore = await loadSpecRestore({
      ...jsonAndYaml,
      project: { dependencies: { yaml: '*' }, failedProofDependencies: { json: '2.0.0' } },
    }, [{ culprits: { json: '1.0.0' } }]);

    expect(getSpecValue(restore)).toMatchObject({ command: 'bell add json@1.0.0', addsDependencies: [] });
  });

  it('takes the call for a partner where the one for the first change does not stand', async () =>
  {
    const restore = await loadSpecRestore({
      ...jsonAndYaml,
      packages: { ...jsonAndYaml.packages, json: [yankedVersion, { version: '2.0.0' }] },
    }, [{ culprits: { json: '1.0.0' } }, { culprits: { yaml: '1.0.0' } }]);

    expect(getSpecValue(restore)).toMatchObject({ command: 'bell add yaml@1.0.0' });
  });

  it('tries the packages the project lists itself first, over all changes', async () =>
  {
    const restore = await loadSpecRestore({
      ...jsonAndYaml,
      project: { dependencies: { api: '*', yaml: '*' } },
      packages: { ...jsonAndYaml.packages, api: [{ version: '1.0.0', dependencies: { json: '*' } }] },
      current: { ...jsonAndYaml.current, api: '1.0.0' },
    }, [{ culprits: { json: '1.0.0' } }, { culprits: { yaml: '1.0.0' } }]);

    expect(getSpecValue(restore)).toMatchObject({ command: 'bell add yaml@1.0.0', addsDependencies: [] });
  });

  it('names the listed one of packages that fit together, also where it is the second', async () =>
  {
    const restore = await loadSpecRestore({
      project: { dependencies: { http: '*' } },
      packages: {
        http: [
          { version: '1.0.0', dependencies: { json: '^1.0.0' } },
          { version: '2.0.0', dependencies: { json: '^2.0.0' } },
        ],
        json: listSpecVersions('1.0.0', '2.0.0'),
      },
      current: { http: '2.0.0', json: '2.0.0' },
    }, [{ culprits: { json: '1.0.0', http: '1.0.0' } }]);

    expect(getSpecValue(restore)).toEqual({
      kind: 'command',
      command: 'bell add http@1.0.0',
      addsDependencies: [],
      movesAlong: [{ kind: 'moved', name: 'json', leftVersion: '2.0.0', tookVersion: '1.0.0' }],
    });
  });

  it('names all packages of a change where no single one brings it back', async () =>
  {
    const listed = await loadSpecRestore(httpWithJson, [{ culprits: { json: '1.0.0', http: '1.0.0' } }]);
    const below = await loadSpecRestore({
      ...httpWithJson,
      project: { dependencies: { api: '*' } },
      packages: { ...httpWithJson.packages, api: [{ version: '1.0.0', dependencies: { http: '*' } }] },
      current: { ...httpWithJson.current, api: '1.0.0' },
    }, [{ culprits: { json: '1.0.0', http: '1.0.0' } }]);

    expect(getSpecValue(listed)).toMatchObject({
      command: 'bell add json@1.0.0 http@1.0.0',
      addsDependencies: [],
      movesAlong: [],
    });
    expect(getSpecValue(below)).toMatchObject({ addsDependencies: ['json', 'http'], movesAlong: [] });
  });

  // The call for http alone takes the newest json that fits it, which no proof held.
  it('brings the whole change back, also where one package of it is at fault', async () =>
  {
    const fixture: RestoreFixture = {
      ...httpWithJson,
      packages: {
        http: [
          { version: '1.0.0', dependencies: { json: '^1.0.0' } },
          { version: '2.0.0', dependencies: { json: '^2.0.0' } },
        ],
        json: listSpecVersions('1.0.0', '1.1.0', '2.0.0'),
      },
    };
    const joint = await loadSpecRestore(fixture, [{ culprits: { http: '1.0.0' }, others: { json: '1.0.0' } }]);
    const single = await loadSpecRestore(fixture, [{ culprits: { http: '1.0.0' }, others: { json: '1.1.0' } }]);

    expect(getSpecValue(joint)).toMatchObject({ command: 'bell add http@1.0.0 json@1.0.0', movesAlong: [] });
    expect(getSpecValue(single)).toMatchObject({
      command: 'bell add http@1.0.0',
      movesAlong: [{ name: 'json', tookVersion: '1.1.0' }],
    });
  });

  it('brings a change back whose other package nothing needs any more', async () =>
  {
    const restore = await loadSpecRestore({
      ...httpWithJson,
      project: { dependencies: { http: '*' } },
      packages: {
        ...httpWithJson.packages,
        http: [{ version: '1.0.0' }, { version: '2.0.0', dependencies: { json: '^2.0.0' } }],
      },
    }, [{ culprits: { http: '1.0.0' }, others: { json: '1.0.0' } }]);

    expect(getSpecValue(restore)).toMatchObject({
      command: 'bell add http@1.0.0',
      movesAlong: [{ kind: 'removed', name: 'json', leftVersion: '2.0.0' }],
    });
  });

  it('offers no call that leaves a package that came back at its bad version', async () =>
  {
    const { inputs, search } = await searchSpecBisect(specJsonComingBack, refuseSpecNewestJson);
    const restore = await loadRestore({ inputs: inputs, changes: listRestoredChanges(search), registry: null });

    // Beside web 1.0.0, zip 2.0.0 would keep json 2.0.0.
    expect(getSpecValue(restore)).toMatchObject({
      command: 'bell add json@1.0.0',
      addsDependencies: ['json'],
      movesAlong: [{ name: 'web', tookVersion: '1.0.0' }, { name: 'zip', tookVersion: '1.0.0' }],
    });
  });

  it('offers no call that leaves a package no proof accepted at the version it came with', async () =>
  {
    const change: SpecRestoredChange = { culprits: { api: '1.0.0' }, broughtAlong: { json: '2.0.0' } };
    const fixture = buildSpecApiBringingJson('*');
    const alone = await loadSpecRestore(fixture, [change]);
    const held = await loadSpecRestore({
      ...fixture,
      project: { dependencies: { api: '*', zip: '*' } },
      packages: { ...fixture.packages, zip: [{ version: '1.0.0', dependencies: { json: '*' } }] },
      current: { ...fixture.current, zip: '1.0.0' },
    }, [change]);

    expect(getSpecValue(alone)).toMatchObject({
      command: 'bell add api@1.0.0',
      movesAlong: [{ kind: 'removed', name: 'json' }],
    });
    expect(getSpecValue(held)).toEqual({ kind: 'none', refusal: { kind: 'no-graph' } });
  });

  it('offers no call that leaves a package that is new in the project', async () =>
  {
    const loadFoundRestore = async (fixture: SpecBisect): Promise<Restore> =>
    {
      const { inputs, search } = await searchSpecBisect(fixture, refuseSpecNewestZlib);

      return getSpecValue(
        await loadRestore({ inputs: inputs, changes: listRestoredChanges(search), registry: null }),
      );
    };
    const webAlone: SpecBisect = {
      ...specZlibComingIn,
      project: { dependencies: { web: '*' } },
      earlier: { web: '1.0.0' },
      current: { web: '2.0.0', zlib: '1.0.0' },
    };

    // Beside web 1.0.0, zip 2.0.0 would keep zlib 1.0.0.
    expect(await loadFoundRestore(specZlibComingIn)).toEqual({ kind: 'none', refusal: { kind: 'no-graph' } });
    expect(await loadFoundRestore(webAlone)).toEqual({
      kind: 'command',
      command: 'bell add web@1.0.0',
      addsDependencies: [],
      movesAlong: [{ kind: 'removed', name: 'zlib', leftVersion: '1.0.0' }],
    });
  });

  it.each<{ title: string; fixture: RestoreFixture; culprits: Record<string, string>; refusal: object; }>([
    {
      title: 'a yanked version',
      fixture: { ...jsonAndYaml, packages: { ...jsonAndYaml.packages, json: [yankedVersion, { version: '2.0.0' }] } },
      culprits: { json: '1.0.0' },
      refusal: { kind: 'yanked' },
    },
    {
      title: 'a version another package keeps out',
      fixture: {
        ...httpWithJson,
        packages: { ...httpWithJson.packages, http: [{ version: '2.0.0', dependencies: { json: '^2.0.0' } }] },
      },
      culprits: { json: '1.0.0' },
      refusal: { kind: 'no-graph' },
    },
    {
      title: 'an override that holds in place of the exact range',
      fixture: { ...jsonAndYaml, project: { ...jsonAndYaml.project, overrides: { json: '^2.0.0' } } },
      culprits: { json: '1.0.0' },
      refusal: { kind: 'no-graph' },
    },
    {
      title: 'packages of two lists that only one call for both would bring back',
      fixture: { ...httpWithJson, project: { dependencies: { http: '*' }, unsafeDependencies: { json: '*' } } },
      culprits: { json: '1.0.0', http: '1.0.0' },
      refusal: { kind: 'no-graph' },
    },
  ])('finds no way back for $title', async ({ fixture, culprits, refusal }) =>
  {
    const restore = await loadSpecRestore(fixture, [{ culprits: culprits }]);

    expect(getSpecValue(restore)).toEqual({ kind: 'none', refusal: refusal });
  });

  it('ends with the error of a search', async () =>
  {
    const fixture = { ...jsonAndYaml, packages: { json: listSpecVersions('1.0.0', '2.0.0') } };
    const restore = await loadSpecRestore(fixture, [{ culprits: { json: '1.0.0' } }]);

    expect(getSpecError(restore)).toEqual(specDocumentError);
  });
});
