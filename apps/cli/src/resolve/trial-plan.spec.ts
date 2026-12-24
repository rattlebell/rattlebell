import type { Lockfile } from '@rattlebell/contract/lockfile';

import { describe, expect, it } from 'vitest';

import { lockfileSchema } from '@rattlebell/contract/lockfile';
import { integritySchema } from '@rattlebell/contract/versions';

import { SPEC_INTEGRITY, SPEC_OTHER_INTEGRITY } from '../testing/project-crates.ts';
import { buildTrialArguments, formatPreparationKey, planTrial } from './trial-plan.ts';
import { buildSpecWorkspacePlan } from './workspace-plan.fixtures.ts';

const specWorkspace = buildSpecWorkspacePlan('prove');

const specIntegrity = integritySchema.parse(SPEC_INTEGRITY);
const specOtherIntegrity = integritySchema.parse(SPEC_OTHER_INTEGRITY);

const buildSpecLockfile = (geometryEntry: Record<string, unknown>): Lockfile =>
{
  return lockfileSchema.parse({ formatVersion: 1, packages: { geometry: { ...geometryEntry, dependencies: [] } } });
};

const specLockfile = buildSpecLockfile({ source: 'registry', version: '1.0.0', integrity: SPEC_INTEGRITY });

const specKeyParams: Parameters<typeof formatPreparationKey>[0] = {
  workspace: specWorkspace,
  trial: planTrial(specWorkspace),
  lockfile: specLockfile,
  integrities: { toolchainIntegrity: specIntegrity, proofKitIntegrity: specIntegrity },
  ownSourcePaths: ['src/main.rt'],
};

describe('planTrial', () =>
{
  it('runs the trial of the root through a script beside the workspace, in both forms', () =>
  {
    const commandStart = ['bazel', 'run', '--script_path=/work/app/.rattlebell/prove/trial.sh', '--color=no'];

    expect(planTrial(specWorkspace)).toEqual({
      bazelPackage: 'app',
      scriptPath: '/work/app/.rattlebell/prove/trial.sh',
      keyPath: '/work/app/.rattlebell/prove/preparation-key',
      bazelCommands: {
        sparing: [...commandStart, '--spare', '--', '//app:app.dev'],
        plain: [...commandStart, '--plain', '--', '//app:app.dev'],
      },
    });
  });
});

describe('buildTrialArguments', () =>
{
  it.each([
    { only: null, scriptArguments: [] },
    { only: 'max', scriptArguments: ['--only', 'max'] },
  ])('passes the prefix $only to the script', (testCase) =>
  {
    expect(buildTrialArguments(testCase.only)).toEqual(testCase.scriptArguments);
  });
});

describe('formatPreparationKey', () =>
{
  it('answers one line, the same for the same values', () =>
  {
    const key = formatPreparationKey(specKeyParams);

    expect(key).not.toBeNull();
    expect(key).not.toContain('\n');
    expect(formatPreparationKey({ ...specKeyParams })).toBe(key);
  });

  it.each<{ title: string; change: Partial<typeof specKeyParams>; }>([
    {
      title: 'the text of a workspace file',
      change: { workspace: { ...specWorkspace, files: [{ relativePath: 'MODULE.bazel', text: '' }] } },
    },
    {
      title: 'the command',
      change: { trial: planTrial({ ...specWorkspace, buildFlags: ['--color=yes'] }) },
    },
    {
      title: 'the integrity of a locked package',
      change: {
        lockfile: buildSpecLockfile({ source: 'registry', version: '1.0.0', integrity: SPEC_OTHER_INTEGRITY }),
      },
    },
    {
      title: 'the integrity of the toolchain',
      change: { integrities: { ...specKeyParams.integrities, toolchainIntegrity: specOtherIntegrity } },
    },
    {
      title: 'the integrity of the proof kit',
      change: { integrities: { ...specKeyParams.integrities, proofKitIntegrity: specOtherIntegrity } },
    },
    { title: 'the paths of the own sources', change: { ownSourcePaths: ['src/extra.rt', 'src/main.rt'] } },
  ])('changes with $title', (testCase) =>
  {
    const key = formatPreparationKey({ ...specKeyParams, ...testCase.change });

    expect(key).not.toBeNull();
    expect(key).not.toBe(formatPreparationKey(specKeyParams));
  });

  it.each<{ title: string; change: Partial<typeof specKeyParams>; }>([
    {
      title: 'the tree of RATTLE_HOME',
      change: { integrities: { toolchainIntegrity: null, proofKitIntegrity: null } },
    },
    {
      title: 'a proof kit without a record of its archive',
      change: { integrities: { ...specKeyParams.integrities, proofKitIntegrity: null } },
    },
    {
      title: 'a path package',
      change: { lockfile: buildSpecLockfile({ source: 'path', path: '../geometry' }) },
    },
  ])('answers null for $title', (testCase) =>
  {
    expect(formatPreparationKey({ ...specKeyParams, ...testCase.change })).toBeNull();
  });
});
