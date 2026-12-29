import { describe, expect, it } from 'vitest';

import type { BellError } from '@rattlebell/contract/errors';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackagePrograms, ProofProject } from '@rattlebell/proof-system/proof-system';

import { packageNameSchema, programNameSchema } from '@rattlebell/contract/names';
import { noPackagePrograms } from '@rattlebell/proof-system/package-programs';
import { getRootCrate } from '@rattlebell/proof-system/proof-project';

import type { InstalledCrates } from '../lib/crate-manifests.ts';
import type { DependencyPrograms, RunCallRest } from './run-choice.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildSpecCrateManifest, specAppLockfile } from '../testing/project-crates.ts';
import {
  chooseDependencyProgram,
  findCrateNameError,
  findDependencyProgram,
  formatDependencyProgramNotice,
  listDirectDependencyCrates,
  nameDependencyPrograms,
} from './dependency-programs.ts';
import { buildInstalledProofProject } from './proof-project.ts';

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

const buildSpecProject = (rootManifest: ProjectManifest, lockedManifests: ProjectManifest[]): ProofProject =>
{
  const installed: InstalledCrates = {
    project: { folderPath: '/work/app', manifest: rootManifest },
    lockfile: specAppLockfile,
    crateManifests: Object.fromEntries(lockedManifests.map((manifest) => [manifest.name, manifest])),
    programs: noPackagePrograms,
  };

  return getSpecValue(buildInstalledProofProject(installed, 'bell run serve'));
};

const buildDependency = (params: {
  name: string;
  version?: string;
  root?: string;
  programNames?: string[];
  faults?: string[];
}): DependencyPrograms =>
{
  const manifest = buildSpecCrateManifest({
    name: params.name,
    version: params.version ?? '1.0.0',
    root: params.root ?? 'src/lib.rt',
  });

  return nameDependencyPrograms(
    getRootCrate(buildSpecProject(manifest, [])),
    buildLoadedPrograms(params.programNames ?? [], params.faults),
  );
};

const files = buildDependency({ name: 'acme__files', version: '2.0.0', programNames: ['serve', 'sync'] });
const http = buildDependency({ name: 'acme__http', version: '1.2.0', programNames: ['serve'] });
const json = buildDependency({ name: 'json' });
const tool = buildDependency({ name: 'tool', root: 'src/main.rt', programNames: ['serve'], faults: ['a fault'] });

const plainCall: RunCallRest = {
  variant: { mode: 'development', target: 'x86_64-linux', compilerFolderPath: null },
  registry: null,
  hasProgramArguments: false,
};

const fullCall: RunCallRest = {
  variant: { mode: 'release', target: 'aarch64-darwin', compilerFolderPath: null },
  registry: 'https://registry.example.com',
  hasProgramArguments: true,
};

describe('findCrateNameError', () =>
{
  const httpManifest = buildSpecCrateManifest({ name: 'acme__http' });
  const findError = (crateManifests: Record<string, ProjectManifest>): BellError | null =>
  {
    return findCrateNameError({
      installed: {
        project: {
          folderPath: '/work/app',
          manifest: buildSpecCrateManifest({ name: 'app', dependencies: { acme__http: '^1.0.0' } }),
        },
        crateManifests: crateManifests,
      },
      rerunCommandLine: 'bell run serve',
    });
  };

  it('takes crates whose folders bear the names of the lockfile', () =>
  {
    expect(findError({ acme__http: httpManifest, json: buildSpecCrateManifest({ name: 'json' }) })).toBeNull();
  });

  it.each([
    { title: 'alone', crateManifests: { zz: httpManifest } },
    { title: 'beside that package', crateManifests: { zz: httpManifest, acme__http: httpManifest } },
  ])('names a crate whose folder bears the name of another package, $title', ({ crateManifests }) =>
  {
    expect(findError(crateManifests)).toEqual({
      code: 'not-installed',
      message: 'rattlebell.lock holds the crate zz, and the rattlebell.json in its folder names it acme__http.',
      fix: 'Run `bell install` in /work/app, then run `bell run serve` again.',
    });
  });
});

describe('listDirectDependencyCrates', () =>
{
  it('lists the direct dependencies of every list by name, a path one included, and none below them', () =>
  {
    const project = buildSpecProject(
      buildSpecCrateManifest({
        name: 'app',
        dependencies: { algebra: { path: '../algebra' } },
        unsafeDependencies: { geometry: '^1.0.0' },
      }),
      [
        buildSpecCrateManifest({ name: 'algebra', dependencies: { geometry: '^1.0.0', numbers: '^1.0.0' } }),
        buildSpecCrateManifest({ name: 'geometry' }),
        buildSpecCrateManifest({ name: 'numbers' }),
      ],
    );

    expect(project.crates.map((crate) => crate.name)).toEqual(['geometry', 'numbers', 'algebra', 'app']);
    expect(listDirectDependencyCrates(project).map((crate) => crate.name)).toEqual(['algebra', 'geometry']);
  });
});

describe('nameDependencyPrograms', () =>
{
  it('takes the programs and the faults of a library', () =>
  {
    expect(
      buildDependency({
        name: 'acme__http',
        version: '1.2.0',
        programNames: ['serve'],
        faults: ['bins/old is a link'],
      }),
    ).toEqual({
      name: 'acme__http',
      version: '1.2.0',
      programs: buildLoadedPrograms(['serve'], ['bins/old is a link']),
    });
  });

  it('counts the programs as a build does', () =>
  {
    const programNames = Array.from({ length: 33 }, (_, index) => `tool_${index}`);

    expect(buildDependency({ name: 'json', programNames: programNames }).programs).toEqual({
      found: [],
      faults: ['the package has 33 programs, and at most 32 are allowed'],
    });
  });

  it('takes none of a package whose root is a program', () =>
  {
    expect(tool.programs).toEqual({ found: [], faults: [] });
  });
});

describe('findDependencyProgram', () =>
{
  it('answers the one dependency with a program of the name', () =>
  {
    expect(findDependencyProgram({ call: plainCall, wantedName: 'sync', dependencies: [files, http, json] })).toEqual({
      success: true,
      value: { dependency: files, programName: 'sync' },
    });
  });

  it('leaves out a dependency whose root is a program', () =>
  {
    const found = getSpecValue(
      findDependencyProgram({ call: plainCall, wantedName: 'serve', dependencies: [http, tool] }),
    );

    expect(found?.dependency).toBe(http);
    expect(findDependencyProgram({ call: plainCall, wantedName: 'tool', dependencies: [http, tool] })).toEqual({
      success: true,
      value: null,
    });
  });

  it('names each of two dependencies with the program, and the call that picks one', () =>
  {
    const params = { wantedName: 'serve', dependencies: [files, http, json] };

    expect(getSpecError(findDependencyProgram({ call: plainCall, ...params }))).toEqual({
      code: 'invalid-request',
      message: 'Several dependencies of the project have a program "serve": @acme/files 2.0.0, @acme/http 1.2.0.',
      fix:
        'Name the package it comes from: `bell run --package @acme/files serve` or `bell run --package @acme/http serve`.',
    });
    expect(getSpecError(findDependencyProgram({ call: fullCall, ...params })).fix).toContain(
      '`bell run --release --target aarch64-darwin --registry https://registry.example.com --package @acme/http serve`, each with the same arguments.',
    );
  });
});

describe('chooseDependencyProgram', () =>
{
  const dependencies = [files, http, json, tool];

  it('takes the program of the package, also where another dependency has the name', () =>
  {
    expect(
      chooseDependencyProgram({
        call: plainCall,
        packageName: http.name,
        wantedName: 'serve',
        dependencies: dependencies,
      }),
    ).toEqual({ success: true, value: { kind: 'found', dependency: http, programName: 'serve' } });
  });

  it.each([
    {
      title: 'a package that is no direct dependency',
      packageName: 'numbers',
      dependencies: dependencies,
      error: {
        code: 'program-not-found',
        message: 'numbers is no direct dependency of the project. It has @acme/files, @acme/http, json, tool.',
        fix:
          'Name one of them behind `--package`, or run `bell add --registry https://registry.example.com numbers` first.',
      },
    },
    {
      title: 'any package in a project without a dependency',
      packageName: 'acme__http',
      dependencies: [],
      error: {
        code: 'program-not-found',
        message: '@acme/http is no direct dependency of the project, which has none.',
        fix: 'To run a program of @acme/http, run `bell add --registry https://registry.example.com @acme/http` first.',
      },
    },
    {
      title: 'a library without a program',
      packageName: 'json',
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
      packageName: 'tool',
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
      packageName: 'acme__files',
      dependencies: dependencies,
      error: {
        code: 'program-not-found',
        message: '@acme/files 2.0.0 has no program "migrate". It has serve, sync.',
        fix:
          'Name one of them, such as `bell run --release --target aarch64-darwin --registry https://registry.example.com --package @acme/files serve`.',
      },
    },
  ])('refuses $title', (testCase) =>
  {
    expect(
      getSpecError(chooseDependencyProgram({
        call: fullCall,
        packageName: packageNameSchema.parse(testCase.packageName),
        wantedName: 'migrate',
        dependencies: testCase.dependencies,
      })),
    ).toMatchObject(testCase.error);
  });

  it('leads a mistyped name to the closest program of the package, and says that the arguments stay', () =>
  {
    const error = getSpecError(
      chooseDependencyProgram({
        call: fullCall,
        packageName: files.name,
        wantedName: 'snyc',
        dependencies: dependencies,
      }),
    );

    expect(error.fix).toBe(
      'Run `bell run --release --target aarch64-darwin --registry https://registry.example.com --package @acme/files sync`, the closest name, with the same arguments.',
    );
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
        call: plainCall,
        packageName: dependency.name,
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
