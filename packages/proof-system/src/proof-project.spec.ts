import type { PackageName } from '@rattlebell/contract/names';

import type { ProofPackage, ProofProjectResult } from './proof-project.ts';
import type { ProofCrate } from './proof-system.ts';

import { projectManifestSchema } from '@rattlebell/contract/manifest';
import { packageNameSchema } from '@rattlebell/contract/names';
import { describe, expect, it } from 'vitest';

import { buildProofProject } from './proof-project.ts';

const toPackageName = (name: string): PackageName =>
{
  return packageNameSchema.parse(name);
};

const buildSpecPackage = (name: string, fields: Record<string, unknown> = {}): ProofPackage =>
{
  return {
    manifest: projectManifestSchema.parse({
      name: name,
      version: '1.0.0',
      description: 'A package of a spec.',
      license: 'MIT',
      ...fields,
    }),
    folderPath: `/packages/${name}`,
  };
};

const getCrates = (result: ProofProjectResult): ProofCrate[] =>
{
  if (result.kind !== 'built')
  {
    throw new Error(`The project ends in the fault ${result.kind}.`);
  }

  return result.project.crates;
};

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
    });

    expect(result).toEqual({ kind: 'cycle', names: ['acme__alpha', 'acme__beta', 'acme__alpha'] });
  });

  it('names a package the root does not depend on', () =>
  {
    const result = buildProofProject({
      rootName: toPackageName('acme__app'),
      packages: [buildSpecPackage('acme__app'), buildSpecPackage('acme__alpha')],
    });

    expect(result).toEqual({ kind: 'package-unreached', name: 'acme__alpha' });
  });

  it('throws where the packages lack the root, which only a caller at fault hands in', () =>
  {
    expect(() =>
    {
      return buildProofProject({ rootName: toPackageName('acme__app'), packages: [] });
    }).toThrow('do not hold its root acme__app');
  });
});
