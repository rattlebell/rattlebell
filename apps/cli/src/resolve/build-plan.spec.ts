import { describe, expect, it } from 'vitest';

import type { BellErrorCode } from '@rattlebell/contract/errors';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { lockfileSchema } from '@rattlebell/contract/lockfile';
import { manifestSchema } from '@rattlebell/contract/manifest';

import { planBuild } from './build-plan.ts';

const SPEC_RATTLE_HOME = '/opt/rattle';
const SPEC_PROJECT_FOLDER_PATH = '/work/app';
const SPEC_OUTPUT_PATH = '/work/app/.rattlebell/build/app';
const SPEC_INTEGRITY = `sha256-${'A'.repeat(43)}=`;
// The arguments before the crate arguments: the compiler, build, and the six options with their values.
const COMMAND_LEADING_ARGUMENT_COUNT = 9;
const LIBRARY_CRATE_COUNT = 7;

const buildSpecManifest = (params: {
  name: string;
  root?: string;
  dependencies?: Record<string, unknown>;
}): Manifest =>
{
  return manifestSchema.parse({
    name: params.name,
    version: '1.0.0',
    description: 'A crate of the spec.',
    license: 'MIT',
    root: params.root,
    dependencies: params.dependencies,
  });
};

const buildRegistryEntry = (dependencies: string[]): Record<string, unknown> =>
{
  return { source: 'registry', version: '1.0.0', integrity: SPEC_INTEGRITY, dependencies: dependencies };
};

const planSpecBuild = (params: {
  packages: Record<string, unknown>;
  rootManifest: Manifest;
  crateRoots?: Record<string, string>;
  projectFolderPath?: string;
}): ReturnType<typeof planBuild> =>
{
  const lockfile = lockfileSchema.parse({ formatVersion: 1, packages: params.packages });

  const crateManifests: Record<PackageName, Manifest> = Object.fromEntries(
    Object.keys(params.packages).map((name) =>
    {
      const root = params.crateRoots?.[name];
      const manifest = root === undefined
        ? buildSpecManifest({ name: name })
        : buildSpecManifest({ name: name, root: root });

      return [name, manifest];
    }),
  );

  return planBuild({
    lockfile: lockfile,
    rootManifest: params.rootManifest,
    crateManifests: crateManifests,
    rattleHome: SPEC_RATTLE_HOME,
    projectFolderPath: params.projectFolderPath ?? SPEC_PROJECT_FOLDER_PATH,
    outputPath: SPEC_OUTPUT_PATH,
  });
};

const getPlannedCommand = (outcome: ReturnType<typeof planBuild>): string[] =>
{
  if (!outcome.success)
  {
    throw new Error(`The plan failed: ${outcome.error.message}`);
  }

  const [step, ...rest] = outcome.value.steps;

  if (step === undefined || rest.length > 0)
  {
    throw new Error('The plan does not hold exactly one step.');
  }

  return step.command;
};

const getProjectCrateArguments = (command: string[]): string[] =>
{
  return command.slice(COMMAND_LEADING_ARGUMENT_COUNT + LIBRARY_CRATE_COUNT);
};

const getProjectCrateNames = (command: string[]): string[] =>
{
  return getProjectCrateArguments(command).map((crateArgument) =>
  {
    return crateArgument.slice(0, crateArgument.indexOf('='));
  });
};

describe('planBuild', () =>
{
  it('plans one rattle build of the library crates, the locked crates in dependency order, and the root', () =>
  {
    const outcome = planSpecBuild({
      packages: {
        geometry: { source: 'path', path: '../geometry', dependencies: ['text_utils'] },
        text_utils: { source: 'registry', version: '1.2.0', integrity: SPEC_INTEGRITY, dependencies: [] },
      },
      rootManifest: buildSpecManifest({
        name: 'app',
        root: 'src/main.rt',
        dependencies: { geometry: { path: '../geometry' }, text_utils: '^1.0.0' },
      }),
    });

    expect(outcome).toEqual({
      success: true,
      value: {
        steps: [{
          crateName: 'app',
          command: [
            '/opt/rattle/build/rattle',
            'build',
            '--unproved',
            '--crate-name',
            'app',
            '--output',
            '/work/app/.rattlebell/build/app',
            '--library-crates',
            'core,os,access,heap,global,alloc,std',
            'core=/opt/rattle/library/core/src/lib.rt',
            'os=/opt/rattle/library/os/src/lib.rt,core',
            'access=/opt/rattle/library/access/src/lib.rt,core,os',
            'heap=/opt/rattle/library/heap/src/lib.rt,core,access,os',
            'global=/opt/rattle/library/global/src/lib.rt,core',
            'alloc=/opt/rattle/library/alloc/src/lib.rt,core,global',
            'std=/opt/rattle/library/std/src/lib.rt,core,access,alloc,global,heap,os',
            'text_utils=/work/app/.rattlebell/crates/text_utils/src/lib.rt,core,std',
            'geometry=/work/app/.rattlebell/crates/geometry/src/lib.rt,core,std,text_utils',
            'app=/work/app/src/main.rt,core,std,geometry,text_utils',
          ],
        }],
      },
    });
  });

  it('orders a chain of crates from the last dependency to the root', () =>
  {
    const outcome = planSpecBuild({
      packages: { a: buildRegistryEntry(['b']), b: buildRegistryEntry(['c']), c: buildRegistryEntry([]) },
      rootManifest: buildSpecManifest({ name: 'app', dependencies: { a: '^1.0.0' } }),
    });

    expect(getProjectCrateNames(getPlannedCommand(outcome))).toEqual(['c', 'b', 'a', 'app']);
  });

  it('gives the root crate the unsafeDependencies of the root manifest among its crate names', () =>
  {
    const outcome = planSpecBuild({
      packages: { geometry: buildRegistryEntry([]), text_utils: buildRegistryEntry([]) },
      rootManifest: manifestSchema.parse({
        ...buildSpecManifest({ name: 'app', dependencies: { text_utils: '^1.0.0' } }),
        unsafeDependencies: { geometry: '^1.0.0' },
      }),
    });

    expect(getProjectCrateArguments(getPlannedCommand(outcome)).at(-1)).toBe(
      'app=/work/app/src/lib.rt,core,std,geometry,text_utils',
    );
  });

  it('reads the root file of a locked crate from its manifest under its link', () =>
  {
    const outcome = planSpecBuild({
      packages: { geometry: buildRegistryEntry([]) },
      rootManifest: buildSpecManifest({ name: 'app', dependencies: { geometry: '^1.0.0' } }),
      crateRoots: { geometry: 'src/main.rt' },
    });

    expect(getProjectCrateArguments(getPlannedCommand(outcome))).toEqual([
      'geometry=/work/app/.rattlebell/crates/geometry/src/main.rt,core,std',
      'app=/work/app/src/lib.rt,core,std,geometry',
    ]);
  });

  it('plans the same command for the same entries in any order', () =>
  {
    const rootManifest = buildSpecManifest({ name: 'app', dependencies: { text_utils: '^1.0.0', geometry: '^1.0.0' } });

    const first = planSpecBuild({
      packages: { geometry: buildRegistryEntry(['text_utils']), text_utils: buildRegistryEntry([]) },
      rootManifest: rootManifest,
    });
    const second = planSpecBuild({
      packages: { geometry: buildRegistryEntry(['text_utils']), text_utils: buildRegistryEntry([]) },
      rootManifest: rootManifest,
    });
    const reordered = planSpecBuild({
      packages: { text_utils: buildRegistryEntry([]), geometry: buildRegistryEntry(['text_utils']) },
      rootManifest: rootManifest,
    });

    expect(second).toEqual(first);
    expect(reordered).toEqual(first);
  });

  it.each<{
    title: string;
    packages: Record<string, unknown>;
    rootDependencies: Record<string, unknown>;
    projectFolderPath: string;
    code: BellErrorCode;
    messageParts: string[];
  }>([
    {
      title: 'a cycle among the locked crates',
      packages: { a: buildRegistryEntry(['b']), b: buildRegistryEntry(['a']) },
      rootDependencies: { a: '^1.0.0' },
      projectFolderPath: SPEC_PROJECT_FOLDER_PATH,
      code: 'resolution-conflict',
      messageParts: ['a → b → a'],
    },
    {
      title: 'a locked crate that depends on the root it is a dependency of',
      packages: { geometry: buildRegistryEntry(['app']) },
      rootDependencies: { geometry: '^1.0.0' },
      projectFolderPath: SPEC_PROJECT_FOLDER_PATH,
      code: 'resolution-conflict',
      messageParts: ['geometry → app → geometry'],
    },
    {
      title: 'a locked crate that depends on the root without the root depending on it',
      packages: { geometry: buildRegistryEntry(['app']) },
      rootDependencies: {},
      projectFolderPath: SPEC_PROJECT_FOLDER_PATH,
      code: 'resolution-conflict',
      messageParts: ['geometry → app'],
    },
    {
      title: 'a dependency of the root without an entry in the lockfile',
      packages: {},
      rootDependencies: { geometry: '^1.0.0' },
      projectFolderPath: SPEC_PROJECT_FOLDER_PATH,
      code: 'not-installed',
      messageParts: ['app', 'geometry'],
    },
    {
      title: 'a dependency of a locked crate without an entry in the lockfile',
      packages: { geometry: buildRegistryEntry(['text_utils']) },
      rootDependencies: { geometry: '^1.0.0' },
      projectFolderPath: SPEC_PROJECT_FOLDER_PATH,
      code: 'not-installed',
      messageParts: ['geometry', 'text_utils'],
    },
    {
      title: 'a comma in the folder of the project',
      packages: {},
      rootDependencies: {},
      projectFolderPath: '/work/a,pp',
      code: 'build-failed',
      messageParts: ['/work/a,pp/src/lib.rt', 'app'],
    },
  ])('answers $code for $title', (testCase) =>
  {
    const outcome = planSpecBuild({
      packages: testCase.packages,
      rootManifest: buildSpecManifest({ name: 'app', dependencies: testCase.rootDependencies }),
      projectFolderPath: testCase.projectFolderPath,
    });

    if (outcome.success)
    {
      throw new Error('The plan succeeded.');
    }

    expect(outcome.error.code).toBe(testCase.code);

    for (const messagePart of testCase.messageParts)
    {
      expect(outcome.error.message).toContain(messagePart);
    }
  });

  it('throws for a locked crate without a manifest', () =>
  {
    const lockfile = lockfileSchema.parse({ formatVersion: 1, packages: { geometry: buildRegistryEntry([]) } });

    expect(() =>
    {
      return planBuild({
        lockfile: lockfile,
        rootManifest: buildSpecManifest({ name: 'app', dependencies: { geometry: '^1.0.0' } }),
        crateManifests: {},
        rattleHome: SPEC_RATTLE_HOME,
        projectFolderPath: SPEC_PROJECT_FOLDER_PATH,
        outputPath: SPEC_OUTPUT_PATH,
      });
    }).toThrow('geometry');
  });
});
