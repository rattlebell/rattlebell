import type { PackageName } from '@rattlebell/contract/names';

import type { ProofPackage, ProofProjectResult } from './proof-project.ts';
import type { ProofCrate } from './proof-system.ts';

import { buildSpecProjectManifest } from '@rattlebell/contract/manifest.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';
import { describe, expect, it } from 'vitest';

import { buildSpecProgram } from './cargo-rattle/spec-project.fixtures.ts';
import { noPackagePrograms } from './package-programs.ts';
import {
  buildProofProject,
  crateRootFilePaths,
  getCrateKind,
  listEntryErrors,
  listProgramNames,
  namePackagePrograms,
} from './proof-project.ts';

const toPackageName = (name: string): PackageName =>
{
  return packageNameSchema.parse(name);
};

const buildSpecPackage = (...manifestArguments: Parameters<typeof buildSpecProjectManifest>): ProofPackage =>
{
  const manifest = buildSpecProjectManifest(...manifestArguments);

  return { manifest: manifest, folderPath: `/packages/${manifest.name}` };
};

const getCrates = (result: ProofProjectResult): ProofCrate[] =>
{
  if (result.kind !== 'built')
  {
    throw new Error(`The project ends in the fault ${result.kind}.`);
  }

  return result.project.crates;
};

describe('crateRootFilePaths', () =>
{
  it('lists the root files of a library before those of a program', () =>
  {
    expect(crateRootFilePaths).toEqual(['src/lib.rt', 'src/lib.rs', 'src/main.rt', 'src/main.rs']);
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
      rootName: toPackageName('acme__app'),
      packages: [
        buildSpecPackage('acme__app', { dependencies: { acme__alpha: '^1.0.0', acme__beta: '^1.0.0' } }),
        buildSpecPackage('acme__alpha', { dependencies: { acme__beta: '^1.0.0', acme__gamma: '^1.0.0' } }),
        buildSpecPackage('acme__beta', { dependencies: { acme__gamma: '^1.0.0' } }),
        buildSpecPackage('acme__gamma'),
      ],
      programs: noPackagePrograms,
    });

    expect(getCrates(result).map((crate) => crate.name)).toEqual([
      'acme__gamma',
      'acme__beta',
      'acme__alpha',
      'acme__app',
    ]);
  });

  it('takes what a crate is from its manifest', () =>
  {
    const result = buildProofProject({
      rootName: toPackageName('acme__app'),
      packages: [
        buildSpecPackage('acme__app', {
          root: 'src/main.rs',
          dependencies: { acme__zeta: '^1.0.0', acme__alpha: '^1.0.0' },
          proof: { proved: true, unprovedModules: ['io'], axioms: ['acme__app-clock'] },
        }),
        buildSpecPackage('acme__alpha'),
        buildSpecPackage('acme__zeta'),
      ],
      programs: noPackagePrograms,
    });

    expect(getCrates(result)).toEqual([
      {
        name: 'acme__alpha',
        version: '1.0.0',
        kind: 'library',
        folderPath: '/packages/acme__alpha',
        rootFilePath: 'src/lib.rt',
        dependencyNames: [],
        unprovedModules: [],
        axioms: [],
      },
      {
        name: 'acme__zeta',
        version: '1.0.0',
        kind: 'library',
        folderPath: '/packages/acme__zeta',
        rootFilePath: 'src/lib.rt',
        dependencyNames: [],
        unprovedModules: [],
        axioms: [],
      },
      {
        name: 'acme__app',
        version: '1.0.0',
        kind: 'program',
        folderPath: '/packages/acme__app',
        rootFilePath: 'src/main.rs',
        dependencyNames: ['acme__alpha', 'acme__zeta'],
        unprovedModules: ['io'],
        axioms: ['acme__app-clock'],
      },
    ]);
  });

  it('names a dependency no package stands for, with the package that wants it', () =>
  {
    const result = buildProofProject({
      rootName: toPackageName('acme__app'),
      packages: [buildSpecPackage('acme__app', { dependencies: { acme__alpha: '^1.0.0' } })],
      programs: noPackagePrograms,
    });

    expect(result).toEqual({ kind: 'package-missing', name: 'acme__alpha', dependentName: 'acme__app' });
  });

  it('names the packages of a cycle, without those that only lead to it', () =>
  {
    const result = buildProofProject({
      rootName: toPackageName('acme__app'),
      packages: [
        buildSpecPackage('acme__app', { dependencies: { acme__alpha: '^1.0.0' } }),
        buildSpecPackage('acme__alpha', { dependencies: { acme__beta: '^1.0.0' } }),
        buildSpecPackage('acme__beta', { dependencies: { acme__alpha: '^1.0.0' } }),
      ],
      programs: noPackagePrograms,
    });

    expect(result).toEqual({ kind: 'cycle', names: ['acme__alpha', 'acme__beta', 'acme__alpha'] });
  });

  it('names a package the root does not depend on', () =>
  {
    const result = buildProofProject({
      rootName: toPackageName('acme__app'),
      packages: [buildSpecPackage('acme__app'), buildSpecPackage('acme__alpha')],
      programs: noPackagePrograms,
    });

    expect(result).toEqual({ kind: 'package-unreached', name: 'acme__alpha' });
  });

  it('throws where the packages lack the root, which only a caller at fault hands in', () =>
  {
    expect(() =>
    {
      return buildProofProject({
        rootName: toPackageName('acme__app'),
        packages: [],
        programs: noPackagePrograms,
      });
    }).toThrow('do not hold its root acme__app');
  });

  it.each([
    { root: 'src/lib.rt', mostBeside: 32 },
    { root: 'src/main.rt', mostBeside: 31 },
  ])('takes $mostBeside programs beside $root, and none of more', ({ root, mostBeside }) =>
  {
    const programs = Array.from({ length: mostBeside + 1 }, (_, index) => buildSpecProgram(`tool_${index}`));
    const buildPrograms = (found: typeof programs): unknown =>
    {
      const result = buildProofProject({
        rootName: toPackageName('acme__app'),
        packages: [buildSpecPackage('acme__app', { root: root })],
        programs: { found: found, faults: ['a fault of the folder'] },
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
      root: 'src/main.rt',
      faults: ['src/main.rt and bins/app are both the program app, and each needs a name of its own'],
      programNames: ['app', 'serve', 'app'],
    },
    {
      title: 'a program beside a library of its name is none',
      root: 'src/lib.rt',
      faults: [],
      programNames: ['serve', 'app'],
    },
  ])('says that $title, before the build as well as for it', (testCase) =>
  {
    const programs = { found: [buildSpecProgram('serve'), buildSpecProgram('app')], faults: [] };
    const rootPackage = buildSpecPackage('acme__app', { root: testCase.root });
    const result = buildProofProject({
      rootName: toPackageName('acme__app'),
      packages: [rootPackage],
      programs: programs,
    });

    if (result.kind !== 'built')
    {
      throw new Error(`The project ends in the fault ${result.kind}.`);
    }

    expect(result.project.programs).toEqual({ found: programs.found, faults: testCase.faults });
    expect(listProgramNames(result.project)).toEqual(testCase.programNames);
    expect(namePackagePrograms({ manifest: rootPackage.manifest, programs: programs })).toEqual({
      programNames: testCase.programNames,
      programs: result.project.programs,
    });
  });
});

describe('listEntryErrors', () =>
{
  it('makes each fault an error of the package without a place, and none of what was found', () =>
  {
    const packageName = toPackageName('acme__app');

    expect(listEntryErrors(packageName, { found: [buildSpecProgram('serve')], faults: ['one', 'two'] })).toEqual([
      { crateName: 'acme__app', message: 'one', place: null },
      { crateName: 'acme__app', message: 'two', place: null },
    ]);
  });
});
