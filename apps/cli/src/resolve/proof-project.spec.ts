import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { ProofProjectUnread } from '@rattlebell/proof-system/proof-crate';
import type { ProofProject } from '@rattlebell/proof-system/proof-system';

import { packageNameSchema } from '@rattlebell/contract/names';
import { projectRules } from '@rattlebell/proof-system/package-rules';
import { buildSpecProgram } from '@rattlebell/proof-system/proof-crate.fixtures';

import { getSpecError } from '../testing/bell-result.ts';
import { buildSpecCrateManifest, buildSpecInstalledProject } from '../testing/project-crates.ts';
import { buildDependencyProofProject, proofProjectOutcomeToResult } from './proof-project.ts';

const appName = packageNameSchema.parse('app');
const geometryName = packageNameSchema.parse('geometry');

describe('proofProjectOutcomeToResult', () =>
{
  const toResult = (outcome: Parameters<typeof proofProjectOutcomeToResult>[0]['outcome']): BellResult<ProofProject> =>
  {
    return proofProjectOutcomeToResult({
      outcome: outcome,
      projectFolderPath: '/work/app',
      rerunCommandLine: 'bell check',
    });
  };

  it('answers a project as it was built', () =>
  {
    const project = buildSpecInstalledProject(buildSpecCrateManifest({ name: 'app' }), []);

    expect(toResult({ kind: 'built', project: project })).toEqual({ success: true, value: project });
  });

  it('names a dependency the lockfile does not hold', () =>
  {
    expect(
      getSpecError(toResult({ kind: 'package-missing', name: geometryName, dependentName: appName })),
    ).toEqual({
      code: 'not-installed',
      message: 'The crate app depends on geometry, which rattlebell.lock does not hold.',
      fix: 'Run `bell install` in /work/app, then run `bell check` again.',
    });
  });

  it('names the crates of a cycle', () =>
  {
    const error = getSpecError(toResult({ kind: 'cycle', names: [appName, geometryName, appName] }));

    expect(error.code).toBe('resolution-conflict');
    expect(error.message).toBe('The crates depend on each other in a cycle: app → geometry → app.');
  });

  it('names a locked crate nothing depends on any more', () =>
  {
    expect(getSpecError(toResult({ kind: 'package-unreached', name: geometryName }))).toEqual({
      code: 'not-installed',
      message: 'rattlebell.lock holds the crate geometry, which no crate of the project depends on any more.',
      fix: 'Run `bell install` in /work/app, then run `bell check` again.',
    });
  });

  it.each<{ part: ProofProjectUnread['part']; actionText: string; }>([
    { part: 'internal-crates', actionText: 'read the internal crates of' },
    { part: 'programs', actionText: 'read the programs of' },
  ])('answers an error of the file system at the $part with the folder of the package', ({ part, actionText }) =>
  {
    const source = {
      manifest: buildSpecCrateManifest({ name: 'geometry' }),
      folderPath: '/work/app/.rattlebell/crates/geometry',
      rules: projectRules,
    };
    const error = getSpecError(toResult({ kind: 'unread', source: source, part: part, code: 'EIO' }));

    expect(error.code).toBe('file-system-failed');
    expect(error.message).toBe(
      `rattlebell could not ${actionText} /work/app/.rattlebell/crates/geometry: the file system answered EIO.`,
    );
  });
});

describe('buildDependencyProofProject', () =>
{
  const programs = { found: [buildSpecProgram('serve')], faults: [] };

  it('takes the dependency as the root in its link, with the crates below it alone and its own programs', () =>
  {
    const algebra = buildSpecCrateManifest({ name: 'algebra', dependencies: { numbers: '^1.0.0' } });
    const app = buildSpecCrateManifest({
      name: 'app',
      root: 'src/main.rt',
      dependencies: { algebra: '^1.0.0', geometry: '^1.0.0' },
    });
    const installedProject = buildSpecInstalledProject(app, [
      algebra,
      buildSpecCrateManifest({ name: 'geometry', dependencies: { algebra: '^1.0.0' } }),
      buildSpecCrateManifest({ name: 'numbers' }),
    ]);
    const project = buildDependencyProofProject(installedProject, { name: algebra.name, programs: programs });

    expect(project.crates.map((crate) => [crate.name, crate.folderPath])).toEqual([
      ['numbers', '/work/app/.rattlebell/crates/numbers'],
      ['algebra', '/work/app/.rattlebell/crates/algebra'],
    ]);
    expect(project.programs).toEqual(programs);
  });
});
