import { describe, expect, it } from 'vitest';

import type { DirectCrate, DirectStep } from './plan.ts';
import type { DirectRecipe } from './recipe.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { rattleRevisionSchema } from '@rattlebell/contract/toolchains';
import { versionSchema } from '@rattlebell/contract/versions';

import { findDirectDoubt, planDirectSteps } from './plan.ts';
import { findDirectRecipe } from './recipe.ts';

const recipe: DirectRecipe = {
  logic: [{ name: 'std', sourceFolderPath: 'antt/lib/src' }],
  linuxLogic: [{ name: 'std', sourceFolderPath: 'antt/lib/src' }, { name: 'Host', sourceFolderPath: 'logic/host' }],
  libraryCrates: [{ name: 'core', dependencyNames: [] }, { name: 'std', dependencyNames: ['core'] }],
  treePaths: [],
  treeSha256: '',
};

const buildSpecDirectCrate = (params: {
  name: string;
  kind?: 'library' | 'program';
  dependencyNames?: string[];
  filePaths?: string[];
}): DirectCrate =>
{
  const rootPath = params.kind === 'program' ? 'src/main.rt' : 'src/lib.rt';

  return {
    crate: {
      name: packageNameSchema.parse(params.name),
      version: versionSchema.parse('1.0.0'),
      kind: params.kind ?? 'library',
      rootPath: rootPath,
      dependencyNames: (params.dependencyNames ?? []).map((it) => packageNameSchema.parse(it)),
      bazelPackage: params.name,
      label: `//${params.name}:${params.name}`,
    },
    filePaths: params.filePaths ?? [rootPath],
  };
};

const planSpecSteps = (crates: DirectCrate[]): DirectStep[] =>
{
  return planDirectSteps({
    recipe: recipe,
    crates: crates,
    treeFolderPath: '/tree',
    kitFolderPath: '/kit',
    outputFolderPath: '/out',
  });
};

const getSpecStep = (steps: DirectStep[], id: string): DirectStep =>
{
  const step = steps.find((candidate) => candidate.id === id);

  if (step === undefined)
  {
    throw new Error(`No step ${id} in ${steps.map((candidate) => candidate.id).join(', ')}.`);
  }

  return step;
};

// The values the option has in the arguments of the step, in their order.
const getOptionValues = (step: DirectStep, option: string): string[] =>
{
  return step.arguments.filter((_argument, index) => step.arguments[index - 1] === option);
};

describe('planDirectSteps', () =>
{
  const steps = planSpecSteps([
    buildSpecDirectCrate({
      name: 'geometry',
      filePaths: ['src/lib.rt', 'specs/Lib.antt', 'lemmas/Sums.antt', 'proofs/Lib.antt', 'proofs/Impls/Add.antt'],
    }),
    buildSpecDirectCrate({ name: 'shapes', dependencyNames: ['geometry'] }),
    buildSpecDirectCrate({ name: 'app', kind: 'program', dependencyNames: ['shapes'] }),
  ]);

  it('plans for a library every step the rules run for it, that of its tests and its machine code included', () =>
  {
    expect(steps.filter((step) => step.crateName === 'geometry').map((step) => step.id)).toEqual([
      'geometry.interface',
      'geometry.bodies',
      'geometry.baseline-object',
      'geometry.object',
      'geometry.contracts',
      'geometry.theorem',
      'geometry.tests.theorem',
      'geometry.typing',
    ]);
    expect(getSpecStep(steps, 'geometry.tests.theorem').arguments).toContain('--tests');
  });

  it('plans for a program its theorem, that of its tests, and the verdict over every crate below', () =>
  {
    expect(steps.filter((step) => step.crateName === 'app').map((step) => step.id)).toEqual([
      'app.bodies',
      'app.theorem',
      'app.tests.theorem',
      'app.verdict',
    ]);

    const verdict = getSpecStep(steps, 'app.verdict');

    expect(getOptionValues(verdict, '--bodies')).toEqual([
      '/kit/library/core/core.rtb',
      '/kit/library/std/std.rtb',
      '/out/geometry/geometry.rtb',
      '/out/shapes/shapes.rtb',
      '/out/app/app.rtb',
    ]);
    expect(verdict.arguments.slice(-5)).toEqual([
      '/kit/library/core/core.theorem',
      '/kit/library/std/std.theorem',
      '/out/geometry/geometry.typing',
      '/out/shapes/shapes.typing',
      '/out/app/app.theorem',
    ]);
    expect(getOptionValues(verdict, '--logic')).toEqual(['std=/tree/antt/lib/src', 'Host=/tree/logic/host']);
  });

  it('gives the contracts no proof but those of impls, and every other proof to the theorem alone', () =>
  {
    const contracts = getSpecStep(steps, 'geometry.contracts');

    expect(getOptionValues(contracts, '--antt')).toEqual([
      'Lemmas/Sums.antt=geometry/lemmas/Sums.antt',
      'Lib.antt=geometry/specs/Lib.antt',
      '../proofs/Impls/Add.antt=geometry/proofs/Impls/Add.antt',
    ]);
    expect(getOptionValues(getSpecStep(steps, 'geometry.theorem'), '--antt')).toEqual([
      'Impls/Add.antt=geometry/proofs/Impls/Add.antt',
      'Lib.antt=geometry/proofs/Lib.antt',
    ]);
  });

  it('gives a crate the contracts of its own dependencies, not of those below them, and its typing all', () =>
  {
    const library = ['/kit/library/core/core.contracts', '/kit/library/std/std.contracts'];

    expect(getOptionValues(getSpecStep(steps, 'app.theorem'), '--contracts')).toEqual([
      ...library,
      '/out/shapes/shapes.contracts',
    ]);
    expect(getOptionValues(getSpecStep(steps, 'shapes.typing'), '--contracts')).toEqual([
      ...library,
      '/out/geometry/geometry.contracts',
    ]);
  });

  it('waits for the step behind each file a step reads', () =>
  {
    const outputs = new Map(steps.flatMap((step) => step.outputPaths.map((path) => [path, step.id])));

    for (const step of steps)
    {
      const readStepIds = step.arguments
        .map((argument) => outputs.get(argument))
        .filter((id) => id !== undefined && id !== step.id);

      expect(step.neededStepIds, step.id).toEqual(expect.arrayContaining(readStepIds));
    }
  });
});

describe('findDirectDoubt', () =>
{
  it('has none about a plain crate', () =>
  {
    expect(findDirectDoubt(buildSpecDirectCrate({ name: 'geometry' }), [], recipe)).toBeNull();
  });

  it('leaves a crate to Bazel that depends on a program', () =>
  {
    const program = buildSpecDirectCrate({ name: 'app', kind: 'program' });
    const above = buildSpecDirectCrate({ name: 'geometry', dependencyNames: ['app'] });

    expect(findDirectDoubt(above, [program.crate, above.crate], recipe)).toContain('app, which is a program');
  });

  it('leaves a crate to Bazel that has the name of a library crate', () =>
  {
    const takenRecipe = { ...recipe, libraryCrates: [{ name: 'geometry', dependencyNames: [] }] };

    expect(findDirectDoubt(buildSpecDirectCrate({ name: 'geometry' }), [], takenRecipe)).toEqual(expect.any(String));
  });

  it.each([
    { name: 'external', filePaths: ['src/lib.rt'] },
    { name: 'geometry', filePaths: ['src/other.rt'] },
    { name: 'geometry', filePaths: ['src/lib.rt', 'src/a b.rt'] },
    { name: 'geometry', filePaths: ['src/lib.rt', 'src/a:b.rt'] },
    { name: 'geometry', filePaths: ['src/lib.rt', 'src/a\\b.rt'] },
    { name: 'geometry', filePaths: ['src/lib.rt', 'proofs/ℕ.antt'] },
    { name: 'geometry', filePaths: ['src/lib.rt', 'src/-x.rt'] },
  ])('leaves $name with $filePaths to Bazel', ({ name, filePaths }) =>
  {
    expect(findDirectDoubt(buildSpecDirectCrate({ name: name, filePaths: filePaths }), [], recipe)).toEqual(
      expect.any(String),
    );
  });
});

describe('findDirectRecipe', () =>
{
  it('knows no commit but the one it was read from', () =>
  {
    expect(findDirectRecipe(rattleRevisionSchema.parse('3237c1496bb7566637d2bacf51c67d8c984d4e56'))).not.toBeNull();
    expect(findDirectRecipe(rattleRevisionSchema.parse('0'.repeat(40)))).toBeNull();
  });
});
