import { describe, expect, it } from 'vitest';

import type { ProjectManifest } from '@rattlebell/contract/manifest';

import { buildSpecProgram } from '@rattlebell/proof-system/proof-crate.fixtures';

import type { InstalledCrates } from '../lib/installed-crates.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildSpecCrateManifest, buildSpecInstalledCrates } from '../testing/project-crates.ts';
import { buildDependencyProofProject, buildInstalledProofProject } from './proof-project.ts';

const buildInstalled = (rootManifest: ProjectManifest, lockedManifests: ProjectManifest[]): InstalledCrates =>
{
  return buildSpecInstalledCrates(
    rootManifest,
    Object.fromEntries(lockedManifests.map((manifest) => [manifest.name, manifest])),
  );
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
    const programs = { found: [buildSpecProgram('serve')], faults: [] };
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

  it('takes a crate once where the folder of another one bears its name too', () =>
  {
    const geometry = buildSpecCrateManifest({ name: 'geometry' });
    const installed = buildSpecInstalledCrates(buildApp({ geometry: '^1.0.0' }), { geometry: geometry, zz: geometry });
    const project = getSpecValue(buildInstalledProofProject(installed, 'bell build'));

    expect(project.crates.map((crate) => crate.name)).toEqual(['geometry', 'app']);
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
  const programs = { found: [buildSpecProgram('serve')], faults: [] };

  it('takes the dependency as the root in its link, with the crates below it alone and its own programs', () =>
  {
    const algebra = buildSpecCrateManifest({ name: 'algebra', dependencies: { numbers: '^1.0.0' } });
    const installed = buildInstalled(buildApp({ algebra: '^1.0.0', geometry: '^1.0.0' }), [
      algebra,
      buildSpecCrateManifest({ name: 'geometry', dependencies: { algebra: '^1.0.0' } }),
      buildSpecCrateManifest({ name: 'numbers' }),
    ]);
    const project = buildDependencyProofProject(
      getSpecValue(buildInstalledProofProject(installed, 'bell run serve')),
      { name: algebra.name, programs: programs },
    );

    expect(project.crates.map((crate) => [crate.name, crate.folderPath])).toEqual([
      ['numbers', '/work/app/.rattlebell/crates/numbers'],
      ['algebra', '/work/app/.rattlebell/crates/algebra'],
    ]);
    expect(project.programs).toEqual(programs);
  });
});
