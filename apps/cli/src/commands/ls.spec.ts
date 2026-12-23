import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { Lockfile } from '@rattlebell/contract/lockfile';

import { lockfileSchema } from '@rattlebell/contract/lockfile';
import { manifestSchema } from '@rattlebell/contract/manifest';

import type { Project } from '../lib/project.ts';

import { loadLockfile } from '../lib/lockfile.ts';
import { loadProject } from '../lib/project.ts';
import { buildRecordingSpecContext, countTerminalWrites } from '../testing/command-context.ts';
import { lsCommand } from './ls.ts';

vi.mock('../lib/project.ts', () =>
{
  return { loadProject: vi.fn() };
});

vi.mock('../lib/lockfile.ts', () =>
{
  return { loadLockfile: vi.fn() };
});

const INTEGRITY = `sha256-${'A'.repeat(43)}=`;

const project: Project = {
  folderPath: '/project',
  manifest: manifestSchema.parse({
    name: 'app',
    version: '1.0.0',
    description: 'An app.',
    license: 'MIT',
    dependencies: {
      serde: '^1.2.0',
      acme__file_path: { path: '../file_path' },
    },
  }),
};

const lockedSerde = { source: 'registry', version: '1.2.3', integrity: INTEGRITY, dependencies: [] };
const lockedFilePath = { source: 'path', path: '../file_path', dependencies: ['serde'] };

const lockfile: Lockfile = lockfileSchema.parse({
  formatVersion: 1,
  packages: { serde: lockedSerde, acme__file_path: lockedFilePath },
});

const arrangeProject = (params: {
  project: BellResult<Project>;
  lockfile: BellResult<Lockfile | null>;
}): void =>
{
  vi.mocked(loadProject).mockResolvedValue(params.project);
  vi.mocked(loadLockfile).mockResolvedValue(params.lockfile);
};

const runLs = (): ReturnType<typeof lsCommand.run> =>
{
  const spec = buildRecordingSpecContext({ cwd: '/project/src', answers: [] });

  return lsCommand.run({ options: {}, positionals: [] }, spec.context);
};

describe('bell ls', () =>
{
  beforeEach(() =>
  {
    vi.clearAllMocks();
  });

  it('lists a range and a path dependency by name with their locked entries, and calls no route', async () =>
  {
    arrangeProject({ project: { success: true, value: project }, lockfile: { success: true, value: lockfile } });
    const spec = buildRecordingSpecContext({ cwd: '/project/src', answers: [] });

    const outcome = await lsCommand.run({ options: {}, positionals: [] }, spec.context);

    expect(outcome).toEqual({
      success: true,
      value: {
        dependencies: [
          {
            name: 'acme__file_path',
            requested: { path: '../file_path' },
            list: 'dependencies',
            isUnsafe: false,
            locked: lockedFilePath,
          },
          { name: 'serde', requested: '^1.2.0', list: 'dependencies', isUnsafe: false, locked: lockedSerde },
        ],
      },
    });
    expect(loadProject).toHaveBeenCalledWith('/project/src');
    expect(loadLockfile).toHaveBeenCalledWith('/project');
    expect(spec.requestedUrls).toEqual([]);
  });

  it('shows the range a path dependency names beside its path in the text', async () =>
  {
    const rangedProject: Project = {
      folderPath: '/project',
      manifest: manifestSchema.parse({
        ...project.manifest,
        dependencies: { acme__file_path: { path: '../file_path', version: '^2.1.0' } },
      }),
    };
    arrangeProject({ project: { success: true, value: rangedProject }, lockfile: { success: true, value: null } });

    const outcome = await runLs();

    expect(outcome.success ? lsCommand.text(outcome.value) : null).toBe(
      '@acme/file_path path ../file_path (^2.1.0): not installed',
    );
  });

  it('lists each dependency with locked null without a lockfile', async () =>
  {
    arrangeProject({ project: { success: true, value: project }, lockfile: { success: true, value: null } });

    const outcome = await runLs();

    expect(outcome.success && outcome.value.dependencies.map((dependency) => dependency.locked)).toEqual([null, null]);
  });

  it('lists a dependency the lockfile holds no entry for with locked null', async () =>
  {
    const partial = lockfileSchema.parse({ formatVersion: 1, packages: { serde: lockedSerde } });
    arrangeProject({ project: { success: true, value: project }, lockfile: { success: true, value: partial } });

    const outcome = await runLs();

    expect(outcome.success && outcome.value.dependencies.map((dependency) => dependency.locked)).toEqual([
      null,
      lockedSerde,
    ]);
  });

  it('lists a dependency named like a member of every object with locked null without an entry of its own', async () =>
  {
    const constructorProject: Project = {
      folderPath: '/project',
      manifest: manifestSchema.parse({ ...project.manifest, dependencies: { constructor: '^1.0.0' } }),
    };
    arrangeProject({
      project: { success: true, value: constructorProject },
      lockfile: { success: true, value: lockfile },
    });

    const outcome = await runLs();

    expect(outcome.success && outcome.value.dependencies.map((dependency) => dependency.locked)).toEqual([null]);
  });

  it('passes on manifest-not-found outside a project', async () =>
  {
    const error = {
      code: 'manifest-not-found',
      message: 'No rattlebell.json in /elsewhere or above.',
      fix: 'Run bell init.',
    } as const;
    arrangeProject({ project: { success: false, error: error }, lockfile: { success: true, value: null } });

    expect(await runLs()).toEqual({ success: false, error: error });
    expect(loadLockfile).not.toHaveBeenCalled();
  });

  it('passes on a failure of the lockfile', async () =>
  {
    const error = {
      code: 'invalid-lockfile',
      message: 'rattlebell.lock does not parse.',
      fix: 'Run bell install.',
    } as const;
    arrangeProject({ project: { success: true, value: project }, lockfile: { success: false, error: error } });

    expect(await runLs()).toEqual({ success: false, error: error });
  });

  it('writes nothing to the terminal', async () =>
  {
    arrangeProject({ project: { success: true, value: project }, lockfile: { success: true, value: lockfile } });

    expect(await countTerminalWrites(runLs)).toBe(0);
  });

  it('prints each dependency with its request and its locked version, path, or not installed', async () =>
  {
    const partial = lockfileSchema.parse({ formatVersion: 1, packages: { acme__file_path: lockedFilePath } });
    arrangeProject({ project: { success: true, value: project }, lockfile: { success: true, value: partial } });

    const outcome = await runLs();

    if (!outcome.success)
    {
      throw new Error(`bell ls failed with ${outcome.error.code}.`);
    }

    expect(lsCommand.text(outcome.value)).toBe(`@acme/file_path path ../file_path: path ../file_path
serde ^1.2.0: not installed`);
  });

  it.each([
    { list: 'unsafeDependencies', range: '^1.2.0', isUnsafe: true },
    { list: 'failedProofDependencies', range: '1.2.3', isUnsafe: false },
  ])('lists the packages of $list among the others by name, each marked with its list', async (example) =>
  {
    const waivingProject: Project = {
      folderPath: '/project',
      manifest: manifestSchema.parse({
        ...project.manifest,
        dependencies: { acme__file_path: { path: '../file_path' } },
        [example.list]: { serde: example.range },
      }),
    };
    arrangeProject({ project: { success: true, value: waivingProject }, lockfile: { success: true, value: lockfile } });

    const outcome = await runLs();

    if (!outcome.success)
    {
      throw new Error(`bell ls failed with ${outcome.error.code}.`);
    }

    expect(outcome.value.dependencies).toMatchObject([
      { name: 'acme__file_path', list: 'dependencies', isUnsafe: false },
      { name: 'serde', list: example.list, isUnsafe: example.isUnsafe },
    ]);
    expect(lsCommand.text(outcome.value)).toBe(`@acme/file_path path ../file_path: path ../file_path
serde ${example.range} (in ${example.list}): 1.2.3`);
  });
});
