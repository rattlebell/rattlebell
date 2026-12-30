import type { ProofProjectResult } from './proof-project.ts';
import type { ProofCrate } from './proof-system.ts';

import { buildSpecProjectManifest } from '@rattlebell/contract/manifest.fixtures';
import { describe, expect, it } from 'vitest';

import { noPackagePrograms } from './package/programs.ts';
import { buildSpecCrate, buildSpecInternalCrate, buildSpecProgram } from './proof-crate.fixtures.ts';
import {
  buildProofProject,
  getCrateKind,
  listDependencyNamesAboveMain,
  listEntryErrors,
  listPackageCrates,
  listProgramNames,
  namePackagePrograms,
  readManifestCrate,
  toDependencyCrate,
} from './proof-project.ts';

const getCrates = (result: ProofProjectResult): ProofCrate[] =>
{
  if (result.kind !== 'built')
  {
    throw new Error(`The project ends in the fault ${result.kind}.`);
  }

  return result.project.crates;
};

describe('readManifestCrate', () =>
{
  it('takes a library that depends on nothing from the defaults of a manifest', () =>
  {
    expect(readManifestCrate(buildSpecProjectManifest('acme__alpha'))).toEqual({
      name: 'acme__alpha',
      version: '1.0.0',
      kind: 'library',
      rootFilePath: 'src/lib.rt',
      dependencyNames: [],
      unprovedModules: [],
      axioms: [],
    });
  });

  it('takes a program, its packages in order, and what it declares as unproved', () =>
  {
    const manifest = buildSpecProjectManifest('acme__app', {
      root: 'src/main.rs',
      dependencies: { acme__zeta: '^1.0.0', acme__alpha: '^1.0.0' },
      proof: { proved: true, unprovedModules: ['io'], axioms: ['acme__app-clock'] },
    });

    expect(readManifestCrate(manifest)).toEqual({
      name: 'acme__app',
      version: '1.0.0',
      kind: 'program',
      rootFilePath: 'src/main.rs',
      dependencyNames: ['acme__alpha', 'acme__zeta'],
      unprovedModules: ['io'],
      axioms: ['acme__app-clock'],
    });
  });
});

describe('getCrateKind', () =>
{
  it.each([
    { rootFilePath: 'src/lib.rt', kind: 'library' },
    { rootFilePath: 'src/lib.rs', kind: 'library' },
    { rootFilePath: 'src/main.rt', kind: 'program' },
    { rootFilePath: 'src/main.rs', kind: 'program' },
    { rootFilePath: 'app/main.rt', kind: 'program' },
    { rootFilePath: 'src/tool.rt', kind: 'library' },
  ])('reads $rootFilePath as a $kind', (testCase) =>
  {
    expect(getCrateKind(testCase.rootFilePath)).toBe(testCase.kind);
  });
});

describe('buildProofProject', () =>
{
  it('orders each crate after those it depends on, with the root last', () =>
  {
    const result = buildProofProject({
      root: buildSpecCrate('acme__app', { dependencyNames: ['acme__alpha', 'acme__beta'] }),
      programs: noPackagePrograms,
      dependencies: [
        buildSpecCrate('acme__alpha', { dependencyNames: ['acme__beta', 'acme__gamma'] }),
        buildSpecCrate('acme__beta', { dependencyNames: ['acme__gamma'] }),
        buildSpecCrate('acme__gamma'),
      ],
    });

    expect(getCrates(result).map((crate) => crate.name)).toEqual([
      'acme__gamma',
      'acme__beta',
      'acme__alpha',
      'acme__app',
    ]);
  });

  it('names a dependency no package stands for, with the package that wants it', () =>
  {
    const result = buildProofProject({
      root: buildSpecCrate('acme__app', { dependencyNames: ['acme__alpha'] }),
      programs: noPackagePrograms,
      dependencies: [],
    });

    expect(result).toEqual({ kind: 'package-missing', name: 'acme__alpha', dependentName: 'acme__app' });
  });

  it('names the packages of a cycle, without those that only lead to it', () =>
  {
    const result = buildProofProject({
      root: buildSpecCrate('acme__app', { dependencyNames: ['acme__alpha'] }),
      programs: noPackagePrograms,
      dependencies: [
        buildSpecCrate('acme__alpha', { dependencyNames: ['acme__beta'] }),
        buildSpecCrate('acme__beta', { dependencyNames: ['acme__alpha'] }),
      ],
    });

    expect(result).toEqual({ kind: 'cycle', names: ['acme__alpha', 'acme__beta', 'acme__alpha'] });
  });

  it('names a package the root does not depend on', () =>
  {
    const result = buildProofProject({
      root: buildSpecCrate('acme__app'),
      programs: noPackagePrograms,
      dependencies: [buildSpecCrate('acme__alpha')],
    });

    expect(result).toEqual({ kind: 'package-unreached', name: 'acme__alpha' });
  });

  it('takes the last of two packages that bear one name, and the root before both', () =>
  {
    const root = buildSpecCrate('acme__app', { dependencyNames: ['acme__alpha'] });
    const lastAlpha = buildSpecCrate('acme__alpha', { folderPath: '/other/alpha' });
    const result = buildProofProject({
      root: root,
      programs: noPackagePrograms,
      dependencies: [buildSpecCrate('acme__alpha'), buildSpecCrate('acme__app'), lastAlpha],
    });

    expect(getCrates(result)).toEqual([lastAlpha, root]);
  });

  it.each([
    { kind: 'library' as const, rootFilePath: 'src/lib.rt', mostBeside: 32 },
    { kind: 'program' as const, rootFilePath: 'src/main.rt', mostBeside: 31 },
  ])('takes $mostBeside programs beside $rootFilePath, and none of more', ({ mostBeside, ...rootFields }) =>
  {
    const programs = Array.from({ length: mostBeside + 1 }, (_, index) => buildSpecProgram(`tool_${index}`));
    const buildPrograms = (found: typeof programs): unknown =>
    {
      const result = buildProofProject({
        root: buildSpecCrate('acme__app', rootFields),
        programs: { found: found, faults: ['a fault of the folder'] },
        dependencies: [],
      });

      return result.kind === 'built' ? result.project.programs : result;
    };

    expect(buildPrograms(programs.slice(1))).toEqual({ found: programs.slice(1), faults: ['a fault of the folder'] });
    expect(buildPrograms(programs)).toEqual({
      found: [],
      faults: ['a fault of the folder', 'the package has 33 programs, and at most 32 are allowed'],
    });
  });

  it.each([
    {
      title: 'a program beside a root program of its name is a fault',
      root: buildSpecCrate('acme__app', { kind: 'program', rootFilePath: 'src/main.rt' }),
      faults: ['src/main.rt and bins/app are both the program app, and each needs a name of its own'],
      programNames: ['app', 'serve', 'app'],
    },
    {
      title: 'a program beside a library of its name is none',
      root: buildSpecCrate('acme__app'),
      faults: [],
      programNames: ['serve', 'app'],
    },
  ])('says that $title, before the build as well as for it', (testCase) =>
  {
    const programs = { found: [buildSpecProgram('serve'), buildSpecProgram('app')], faults: [] };
    const result = buildProofProject({ root: testCase.root, programs: programs, dependencies: [] });

    if (result.kind !== 'built')
    {
      throw new Error(`The project ends in the fault ${result.kind}.`);
    }

    expect(result.project.programs).toEqual({ found: programs.found, faults: testCase.faults });
    expect(listProgramNames(result.project)).toEqual(testCase.programNames);
    expect(namePackagePrograms({
      packageName: testCase.root.name,
      rootFilePath: testCase.root.rootFilePath,
      programs: programs,
    })).toEqual({ programNames: testCase.programNames, programs: result.project.programs });
  });
});

describe('listEntryErrors', () =>
{
  it('makes each fault an error of the package without a place, and none of what was found', () =>
  {
    const packageName = buildSpecCrate('acme__app').name;

    expect(listEntryErrors(packageName, { found: [buildSpecProgram('serve')], faults: ['one', 'two'] })).toEqual([
      { crateName: 'acme__app', message: 'one', place: null },
      { crateName: 'acme__app', message: 'two', place: null },
    ]);
  });
});

// The main crate uses codec, which uses wire. Nothing uses trace, which uses wire too.
const internalCrates = {
  found: [
    buildSpecInternalCrate('acme__http___wire'),
    buildSpecInternalCrate('acme__http___trace', ['acme__http___wire']),
    buildSpecInternalCrate('acme__http___codec', ['acme__http___wire']),
  ],
  faults: [],
};

describe('toDependencyCrate', () =>
{
  it('leaves out the internal crates the main crate reaches by no way, and keeps the faults', () =>
  {
    const crate = buildSpecCrate('acme__http', {
      usedCrateNames: ['acme__http___codec'],
      internalCrates: { ...internalCrates, faults: ['a fault of the folder'] },
    });

    expect(toDependencyCrate(crate)).toEqual({
      ...crate,
      internalCrates: {
        found: internalCrates.found.filter((entry) => entry.name !== 'acme__http___trace'),
        faults: ['a fault of the folder'],
      },
    });
  });
});

describe('listPackageCrates', () =>
{
  it('puts the main crate behind those it reaches, and hands it to every other one', () =>
  {
    const crate = buildSpecCrate('acme__http', {
      dependencyNames: ['acme__log'],
      usedCrateNames: ['acme__http___codec'],
      internalCrates: internalCrates,
    });

    expect(listPackageCrates(crate).map((entry) => [entry.name, entry.folderPath, entry.dependencyNames])).toEqual([
      ['acme__http___wire', 'crates/wire', ['acme__log']],
      ['acme__http___codec', 'crates/codec', ['acme__log', 'acme__http___wire']],
      ['acme__http', '.', ['acme__log', 'acme__http___codec']],
      ['acme__http___trace', 'crates/trace', ['acme__log', 'acme__http___wire', 'acme__http']],
    ]);
  });

  it('says of each crate what it is to the package', () =>
  {
    const crate = buildSpecCrate('acme__http', {
      usedCrateNames: ['acme__http___codec'],
      internalCrates: internalCrates,
    });

    expect(listPackageCrates(crate).map((entry) => entry.role)).toEqual([
      { kind: 'internal', folderName: 'wire' },
      { kind: 'internal', folderName: 'codec' },
      { kind: 'main' },
      { kind: 'internal', folderName: 'trace' },
    ]);
  });

  it('hands a main crate that is a program to none', () =>
  {
    const crate = buildSpecCrate('acme__http', {
      kind: 'program',
      rootFilePath: 'src/main.rt',
      internalCrates: internalCrates,
    });

    expect(listPackageCrates(crate).map((entry) => [entry.name, entry.kind, entry.dependencyNames])).toEqual([
      ['acme__http', 'program', []],
      ['acme__http___wire', 'library', []],
      ['acme__http___trace', 'library', ['acme__http___wire']],
      ['acme__http___codec', 'library', ['acme__http___wire']],
    ]);
  });
});

describe('listDependencyNamesAboveMain', () =>
{
  it('hands a program its packages, the internal crates it uses, and the library of the package', () =>
  {
    const crate = buildSpecCrate('acme__http', { dependencyNames: ['acme__log'], internalCrates: internalCrates });
    const program = buildSpecProgram('serve', ['acme__http___wire']);

    expect(listDependencyNamesAboveMain(crate, program)).toEqual(['acme__log', 'acme__http___wire', 'acme__http']);
    expect(listDependencyNamesAboveMain({ ...crate, kind: 'program' }, program)).toEqual([
      'acme__log',
      'acme__http___wire',
    ]);
  });
});
