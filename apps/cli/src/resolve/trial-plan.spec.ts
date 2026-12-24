import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { Integrity } from '@rattlebell/contract/versions';

import { describe, expect, it } from 'vitest';

import type { WorkspacePlan } from './workspace-plan.ts';

import { lockfileSchema } from '@rattlebell/contract/lockfile';
import { integritySchema } from '@rattlebell/contract/versions';

import { buildTrialCommand, formatPreparationKey, planTrial } from './trial-plan.ts';
import { buildSpecWorkspaceCrate } from './workspace-plan.fixtures.ts';

const specWorkspace: WorkspacePlan = {
  workspaceFolderPath: '/work/app/.rattlebell/prove/workspace',
  outputFolderPath: '/work/app/.rattlebell/prove',
  files: [{ relativePath: 'MODULE.bazel', text: 'bazel_dep(name = "rattle")\n' }],
  sourceCopies: [],
  crates: [
    buildSpecWorkspaceCrate({ name: 'geometry' }),
    buildSpecWorkspaceCrate({ name: 'app', kind: 'program', dependencyNames: ['geometry'] }),
  ],
  buildFlags: ['--color=no'],
  downloadFlags: { sparing: ['--spare'], plain: ['--plain'] },
};

const buildSpecIntegrity = (letter: string): Integrity =>
{
  return integritySchema.parse(`sha256-${letter.repeat(43)}=`);
};

const buildSpecLockfile = (geometryEntry: Record<string, unknown>): Lockfile =>
{
  return lockfileSchema.parse({ formatVersion: 1, packages: { geometry: { ...geometryEntry, dependencies: [] } } });
};

const specLockfile = buildSpecLockfile({ source: 'registry', version: '1.0.0', integrity: buildSpecIntegrity('A') });

const specKeyParams: Parameters<typeof formatPreparationKey>[0] = {
  workspace: specWorkspace,
  trial: planTrial(specWorkspace),
  lockfile: specLockfile,
  integrities: { toolchainIntegrity: buildSpecIntegrity('A'), proofKitIntegrity: buildSpecIntegrity('A') },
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

describe('buildTrialCommand', () =>
{
  it.each([
    { only: null, command: ['/work/app/.rattlebell/prove/trial.sh'] },
    { only: 'max', command: ['/work/app/.rattlebell/prove/trial.sh', '--only', 'max'] },
  ])('starts the script for the prefix $only', (testCase) =>
  {
    expect(buildTrialCommand(planTrial(specWorkspace), testCase.only)).toEqual(testCase.command);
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
        lockfile: buildSpecLockfile({ source: 'registry', version: '1.0.0', integrity: buildSpecIntegrity('E') }),
      },
    },
    {
      title: 'the integrity of the toolchain',
      change: { integrities: { ...specKeyParams.integrities, toolchainIntegrity: buildSpecIntegrity('E') } },
    },
    {
      title: 'the integrity of the proof kit',
      change: { integrities: { ...specKeyParams.integrities, proofKitIntegrity: buildSpecIntegrity('E') } },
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
