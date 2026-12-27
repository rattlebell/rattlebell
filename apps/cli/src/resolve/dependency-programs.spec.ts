import { describe, expect, it } from 'vitest';

import type { PackagePrograms } from '@rattlebell/proof-system/proof-system';

import { programNameSchema } from '@rattlebell/contract/names';

import type { DependencyPrograms } from './dependency-programs.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import {
  chooseDependencyProgram,
  findDependencyProgram,
  formatDependencyProgramNotice,
  listDirectDependencyManifests,
  nameDependencyPrograms,
} from './dependency-programs.ts';

const buildLoadedPrograms = (names: string[], faults: string[] = []): PackagePrograms =>
{
  return {
    found: names.map((name) =>
    {
      return { name: programNameSchema.parse(name), folderPath: `bins/${name}`, rootFilePath: 'src/main.rt' };
    }),
    faults: faults,
  };
};

const buildDependency = (params: {
  name: string;
  version?: string;
  root?: string;
  programNames?: string[];
  faults?: string[];
}): DependencyPrograms =>
{
  return nameDependencyPrograms(
    buildSpecCrateManifest({
      name: params.name,
      version: params.version ?? '1.0.0',
      root: params.root ?? 'src/lib.rt',
    }),
    buildLoadedPrograms(params.programNames ?? [], params.faults),
  );
};

const files = buildDependency({ name: 'acme__files', version: '2.0.0', programNames: ['serve', 'sync'] });
const http = buildDependency({ name: 'acme__http', version: '1.2.0', programNames: ['serve'] });
const json = buildDependency({ name: 'json' });
const tool = buildDependency({ name: 'tool', root: 'src/main.rt', programNames: ['serve'], faults: ['a fault'] });

type SpecCall = Pick<Parameters<typeof findDependencyProgram>[0], 'variant' | 'programArguments'>;

const plainCall: SpecCall = {
  variant: { mode: 'development', target: 'x86_64-linux' },
  programArguments: [],
};

const callWithOptions: SpecCall = {
  variant: { mode: 'release', target: 'aarch64-darwin' },
  programArguments: ['--port', '8000', 'a b'],
};

describe('listDirectDependencyManifests', () =>
{
  const algebra = buildSpecCrateManifest({ name: 'algebra' });
  const geometry = buildSpecCrateManifest({ name: 'geometry', dependencies: { numbers: '^1.0.0' } });
  const numbers = buildSpecCrateManifest({ name: 'numbers' });

  it('lists the direct dependencies of every list by name, a path one included, and none below them', () =>
  {
    const manifest = buildSpecCrateManifest({
      name: 'app',
      dependencies: { geometry: { path: '../geometry' } },
      unsafeDependencies: { algebra: '^1.0.0' },
    });

    expect(listDirectDependencyManifests({
      project: { folderPath: '/work/app', manifest: manifest },
      crateManifests: { [geometry.name]: geometry, [numbers.name]: numbers, [algebra.name]: algebra },
    })).toEqual([algebra, geometry]);
  });

  it('throws for a dependency the installed crates lack, which the project for the compiler refuses before', () =>
  {
    const manifest = buildSpecCrateManifest({ name: 'app', dependencies: { geometry: '^1.0.0' } });

    expect(() =>
    {
      return listDirectDependencyManifests({
        project: { folderPath: '/work/app', manifest: manifest },
        crateManifests: {},
      });
    }).toThrow('do not hold the dependency geometry');
  });
});

describe('nameDependencyPrograms', () =>
{
  it('names the programs and the faults of a library, and keeps the programs as they were loaded', () =>
  {
    const programs = buildLoadedPrograms(['serve'], ['bins/old is a link']);

    expect(nameDependencyPrograms(buildSpecCrateManifest({ name: 'acme__http', version: '1.2.0' }), programs)).toEqual({
      name: 'acme__http',
      version: '1.2.0',
      programs: programs,
      programNames: ['serve'],
      faults: ['bins/old is a link'],
    });
  });

  it('names none of a package whose root is a program', () =>
  {
    expect(tool).toMatchObject({ programNames: [], faults: [] });
  });
});

describe('findDependencyProgram', () =>
{
  it('answers the one dependency with a program of the name', () =>
  {
    expect(findDependencyProgram({ ...plainCall, wantedName: 'sync', dependencies: [files, http, json] })).toEqual({
      success: true,
      value: { dependency: files, programName: 'sync' },
    });
  });

  it('leaves out a dependency whose root is a program', () =>
  {
    const found = getSpecValue(
      findDependencyProgram({ ...plainCall, wantedName: 'serve', dependencies: [http, tool] }),
    );

    expect(found?.dependency).toBe(http);
    expect(findDependencyProgram({ ...plainCall, wantedName: 'tool', dependencies: [http, tool] })).toEqual({
      success: true,
      value: null,
    });
  });

  it('names each of two dependencies with the program, and the call that picks one', () =>
  {
    const params = { wantedName: 'serve', dependencies: [files, http, json] };

    expect(getSpecError(findDependencyProgram({ ...plainCall, ...params }))).toEqual({
      code: 'invalid-request',
      message: 'Several dependencies of the project have a program "serve": @acme/files 2.0.0, @acme/http 1.2.0.',
      fix:
        'Name the package it comes from: `bell run --package @acme/files serve` or `bell run --package @acme/http serve`.',
    });
    expect(getSpecError(findDependencyProgram({ ...callWithOptions, ...params })).fix).toContain(
      `\`bell run --release --target aarch64-darwin --package @acme/http serve --port 8000 'a b'\``,
    );
  });
});

describe('chooseDependencyProgram', () =>
{
  const dependencies = [files, http, json, tool];

  it.each(['@acme/http', 'acme__http', '@Acme/HTTP'])('takes the program of the package typed as %s', (packageText) =>
  {
    expect(
      chooseDependencyProgram({
        ...plainCall,
        packageText: packageText,
        wantedName: 'serve',
        dependencies: dependencies,
      }),
    ).toEqual({ success: true, value: { kind: 'found', dependency: http, programName: 'serve' } });
  });

  it.each([
    {
      title: 'a text that is no package name',
      packageText: '@acme/file-path',
      dependencies: dependencies,
      error: { code: 'invalid-package-name' },
    },
    {
      title: 'a package that is no direct dependency',
      packageText: 'numbers',
      dependencies: dependencies,
      error: {
        code: 'program-not-found',
        message: 'numbers is no direct dependency of the project. It has @acme/files, @acme/http, json, tool.',
        fix: 'Name one of them behind `--package`, or run `bell add numbers` first.',
      },
    },
    {
      title: 'any package in a project without a dependency',
      packageText: '@acme/http',
      dependencies: [],
      error: {
        code: 'program-not-found',
        message: '@acme/http is no direct dependency of the project, which has none.',
        fix: 'To run a program of @acme/http, run `bell add @acme/http` first.',
      },
    },
    {
      title: 'a library without a program',
      packageText: 'json',
      dependencies: dependencies,
      error: {
        code: 'program-not-found',
        message:
          'json 1.0.0 brings no program to a project that depends on it. Only a library brings any, each in a folder below bins/.',
        fix:
          'Name a dependency that brings one, of @acme/files, @acme/http, or leave out `--package` to run a script or a program of the project itself.',
      },
    },
    {
      title: 'a package whose root is a program, where no other dependency brings one',
      packageText: 'tool',
      dependencies: [json, tool],
      error: {
        code: 'program-not-found',
        message:
          'tool 1.0.0 brings no program to a project that depends on it. Only a library brings any, each in a folder below bins/.',
        fix:
          'No dependency of the project brings one, so leave out `--package` to run a script or a program of the project itself.',
      },
    },
    {
      title: 'a program the package does not have',
      packageText: '@acme/files',
      dependencies: dependencies,
      error: {
        code: 'program-not-found',
        message: '@acme/files 2.0.0 has no program "migrate". It has serve, sync.',
        fix:
          `Name one of them, such as \`bell run --release --target aarch64-darwin --package @acme/files serve --port 8000 'a b'\`.`,
      },
    },
  ])('refuses $title', (testCase) =>
  {
    expect(
      getSpecError(chooseDependencyProgram({
        ...callWithOptions,
        packageText: testCase.packageText,
        wantedName: 'migrate',
        dependencies: testCase.dependencies,
      })),
    ).toMatchObject(testCase.error);
  });

  it.each([
    { title: 'a program beside a fault', programNames: ['serve'], kind: 'found' },
    { title: 'a missing one beside a fault', programNames: ['sync'], kind: 'faulty' },
    { title: 'a missing one where the fault leaves no program', programNames: [], kind: 'faulty' },
  ])('answers $title as $kind', (testCase) =>
  {
    const dependency = buildDependency({
      name: 'acme__http',
      programNames: testCase.programNames,
      faults: ['the folder "bins/Serve" names no program'],
    });

    expect(
      getSpecValue(chooseDependencyProgram({
        ...plainCall,
        packageText: '@acme/http',
        wantedName: 'serve',
        dependencies: [dependency],
      })),
    ).toMatchObject({ kind: testCase.kind, dependency: dependency });
  });
});

describe('formatDependencyProgramNotice', () =>
{
  it('says where the program comes from, and that it is not the proved file', () =>
  {
    expect(formatDependencyProgramNotice({ dependency: http, programName: programNameSchema.parse('serve') })).toBe(
      'serve is a program of @acme/http 1.2.0, built on this machine from its installed source. It is not the file the registry proved.',
    );
  });
});
