import { describe, expect, it } from 'vitest';

import type { ProjectManifest } from '@rattlebell/contract/manifest';

import { programNameSchema } from '@rattlebell/contract/names';
import { noPackagePrograms } from '@rattlebell/proof-system/package-programs';

import type { InstalledCrates } from '../lib/crate-manifests.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildSpecCrateManifest, specAppLockfile } from '../testing/project-crates.ts';
import { buildDependencyProofProject, buildInstalledProofProject } from './proof-project.ts';

const buildInstalled = (rootManifest: ProjectManifest, lockedManifests: ProjectManifest[]): InstalledCrates =>
{
  return {
    project: { folderPath: '/work/app', manifest: rootManifest },
    lockfile: specAppLockfile,
    crateManifests: Object.fromEntries(lockedManifests.map((manifest) => [manifest.name, manifest])),
    programs: noPackagePrograms,
  };
};

const buildApp = (dependencies: Record<string, unknown>): ProjectManifest =>
{
  return buildSpecCrateManifest({ name: 'app', root: 'src/main.rt', dependencies: dependencies });
};

describe('buildInstalledProofProject', () =>
{
  it('orders each crate after its dependencies, the locked ones in their links and the root in its folder', () =>
  {
    const installed = buildInstalled(
      buildApp({ algebra: '^1.0.0', geometry: '^1.0.0' }),
      [
        buildSpecCrateManifest({ name: 'algebra', dependencies: { geometry: '^1.0.0' } }),
        buildSpecCrateManifest({ name: 'geometry' }),
      ],
    );
    const project = getSpecValue(buildInstalledProofProject(installed, 'bell build'));

    expect(project.crates.map((crate) => [crate.name, crate.kind, crate.folderPath])).toEqual([
      ['geometry', 'library', '/work/app/.rattlebell/crates/geometry'],
      ['algebra', 'library', '/work/app/.rattlebell/crates/algebra'],
      ['app', 'program', '/work/app'],
    ]);
  });

  it('takes the programs beside the root', () =>
  {
    const programs = {
      found: [{ name: programNameSchema.parse('serve'), folderPath: 'bins/serve', rootFilePath: 'src/main.rt' }],
      faults: [],
    };
    const installed = { ...buildInstalled(buildApp({}), []), programs: programs };

    expect(getSpecValue(buildInstalledProofProject(installed, 'bell build')).programs).toEqual(programs);
  });

  it('names a dependency the lockfile does not hold', () =>
  {
    const installed = buildInstalled(buildApp({ geometry: '^1.0.0' }), []);

    expect(getSpecError(buildInstalledProofProject(installed, 'bell check'))).toEqual({
      code: 'not-installed',
      message: 'The crate app depends on geometry, which rattlebell.lock does not hold.',
      fix: 'Run `bell install` in /work/app, then run `bell check` again.',
    });
  });

  it('names the crates of a cycle, also of one through the root', () =>
  {
    const installed = buildInstalled(
      buildApp({ geometry: '^1.0.0' }),
      [buildSpecCrateManifest({ name: 'geometry', dependencies: { app: '^1.0.0' } })],
    );
    const error = getSpecError(buildInstalledProofProject(installed, 'bell build'));

    expect(error.code).toBe('resolution-conflict');
    expect(error.message).toBe('The crates depend on each other in a cycle: app → geometry → app.');
  });

  it('names a locked crate nothing depends on any more', () =>
  {
    const installed = buildInstalled(buildApp({}), [buildSpecCrateManifest({ name: 'geometry' })]);

    expect(getSpecError(buildInstalledProofProject(installed, 'bell prove'))).toEqual({
      code: 'not-installed',
      message: 'rattlebell.lock holds the crate geometry, which no crate of the project depends on any more.',
      fix: 'Run `bell install` in /work/app, then run `bell prove` again.',
    });
  });
});

describe('buildDependencyProofProject', () =>
{
  const programs = {
    found: [{ name: programNameSchema.parse('serve'), folderPath: 'bins/serve', rootFilePath: 'src/main.rt' }],
    faults: [],
  };

  it('takes the dependency as the root in its link, with the crates below it alone and its own programs', () =>
  {
    const algebra = buildSpecCrateManifest({ name: 'algebra', dependencies: { numbers: '^1.0.0' } });
    const project = getSpecValue(buildDependencyProofProject({
      installed: buildInstalled(buildApp({ algebra: '^1.0.0', geometry: '^1.0.0' }), [
        algebra,
        buildSpecCrateManifest({ name: 'geometry', dependencies: { algebra: '^1.0.0' } }),
        buildSpecCrateManifest({ name: 'numbers' }),
      ]),
      name: algebra.name,
      programs: programs,
      rerunCommandLine: 'bell run serve',
    }));

    expect(project.crates.map((crate) => [crate.name, crate.folderPath])).toEqual([
      ['numbers', '/work/app/.rattlebell/crates/numbers'],
      ['algebra', '/work/app/.rattlebell/crates/algebra'],
    ]);
    expect(project.programs).toEqual(programs);
  });

  it('names a crate below the dependency the lockfile does not hold', () =>
  {
    const algebra = buildSpecCrateManifest({ name: 'algebra', dependencies: { numbers: '^1.0.0' } });
    const error = getSpecError(buildDependencyProofProject({
      installed: buildInstalled(buildApp({ algebra: '^1.0.0' }), [algebra]),
      name: algebra.name,
      programs: programs,
      rerunCommandLine: 'bell run serve',
    }));

    expect(error).toEqual({
      code: 'not-installed',
      message: 'The crate algebra depends on numbers, which rattlebell.lock does not hold.',
      fix: 'Run `bell install` in /work/app, then run `bell run serve` again.',
    });
  });
});
