import { describe, expect, it } from 'vitest';

import { integritySchema } from '@rattlebell/contract/versions';

import {
  buildSpecAppLockfile,
  buildSpecRegistryEntry,
  SPEC_INTEGRITY,
  SPEC_OTHER_INTEGRITY,
  specAppLockfile,
} from '../testing/project-crates.ts';
import { buildTrialArguments, formatPreparationKey, formatPreparationRecord, planTrial } from './trial-plan.ts';
import { buildSpecWorkspacePlan } from './workspace-plan.fixtures.ts';

const specWorkspace = buildSpecWorkspacePlan('prove');

const specIntegrity = integritySchema.parse(SPEC_INTEGRITY);
const specOtherIntegrity = integritySchema.parse(SPEC_OTHER_INTEGRITY);

const specKeyParams: Parameters<typeof formatPreparationKey>[0] = {
  workspace: specWorkspace,
  trial: planTrial(specWorkspace),
  lockfile: specAppLockfile,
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
      bazelCommands: {
        sparing: [...commandStart, '--spare', '--', '//app:app.dev'],
        plain: [...commandStart, '--plain', '--', '//app:app.dev'],
      },
    });
  });
});

describe('formatPreparationRecord', () =>
{
  it('differs by the key and by the digest of the script', () =>
  {
    const record = formatPreparationRecord('key', 'aa');

    expect(formatPreparationRecord('key', 'aa')).toBe(record);
    expect(formatPreparationRecord('other', 'aa')).not.toBe(record);
    expect(formatPreparationRecord('key', 'ab')).not.toBe(record);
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
        lockfile: buildSpecAppLockfile({ ...buildSpecRegistryEntry([]), integrity: SPEC_OTHER_INTEGRITY }),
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
      change: { lockfile: buildSpecAppLockfile({ source: 'path', path: '../geometry', dependencies: [] }) },
    },
  ])('answers null for $title', (testCase) =>
  {
    expect(formatPreparationKey({ ...specKeyParams, ...testCase.change })).toBeNull();
  });
});
