import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';

import { lockfileFormat2Schema } from '@rattlebell/contract/lockfile';
import { projectManifestSchema } from '@rattlebell/contract/manifest';

import type { ProjectFiles } from '../lib/project-files.ts';
import type { Project } from '../lib/project.ts';

import { loadNearestProjectFiles } from '../lib/project-files.ts';
import { getSpecValue } from '../testing/bell-result.ts';
import { buildRecordingSpecContext, countTerminalWrites } from '../testing/command-context.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { lsCommand } from './ls.ts';

vi.mock('../lib/project-files.ts', () =>
{
  return { loadNearestProjectFiles: vi.fn() };
});

const INTEGRITY = `sha256-${'A'.repeat(43)}=`;

const project: Project = {
  folderPath: '/project',
  manifest: projectManifestSchema.parse({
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

const lockfile: LockfileFormat2 = lockfileFormat2Schema.parse({
  formatVersion: 2,
  packages: { serde: lockedSerde, acme__file_path: lockedFilePath },
});

const arrangeProjectFiles = (files: ProjectFiles): void =>
{
  vi.mocked(loadNearestProjectFiles).mockResolvedValue({ success: true, value: files });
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
    arrangeProjectFiles({ project: project, lockfile: lockfile });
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
    expect(loadNearestProjectFiles).toHaveBeenCalledWith('/project/src');
    expect(spec.requestedUrls).toEqual([]);
  });

  it('shows the range a path dependency names beside its path', async () =>
  {
    const rangedProject: Project = {
      folderPath: '/project',
      manifest: projectManifestSchema.parse({
        ...project.manifest,
        dependencies: { acme__file_path: { path: '../file_path', version: '^2.1.0' } },
      }),
    };
    arrangeProjectFiles({ project: rangedProject, lockfile: null });

    expect(drawSpecResult(lsCommand, getSpecValue(await runLs())).plain).toBe(
      `Package          Requested                   Locked
@acme/file_path  path ../file_path (^2.1.0)  not installed
`,
    );
  });

  it('lists each dependency with locked null without a lockfile', async () =>
  {
    arrangeProjectFiles({ project: project, lockfile: null });

    const outcome = await runLs();

    expect(outcome.success && outcome.value.dependencies.map((dependency) => dependency.locked)).toEqual([null, null]);
  });

  it('lists a dependency the lockfile holds no entry for with locked null', async () =>
  {
    const partial = lockfileFormat2Schema.parse({ formatVersion: 2, packages: { serde: lockedSerde } });
    arrangeProjectFiles({ project: project, lockfile: partial });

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
      manifest: projectManifestSchema.parse({ ...project.manifest, dependencies: { constructor: '^1.0.0' } }),
    };
    arrangeProjectFiles({ project: constructorProject, lockfile: lockfile });

    const outcome = await runLs();

    expect(outcome.success && outcome.value.dependencies.map((dependency) => dependency.locked)).toEqual([null]);
  });

  it('passes on a failure of the project files', async () =>
  {
    const error = {
      code: 'invalid-lockfile',
      message: 'rattlebell.lock does not parse.',
      fix: 'Run bell install.',
    } as const;
    vi.mocked(loadNearestProjectFiles).mockResolvedValue({ success: false, error: error });

    expect(await runLs()).toEqual({ success: false, error: error });
  });

  it('writes nothing to the terminal', async () =>
  {
    arrangeProjectFiles({ project: project, lockfile: lockfile });

    expect(await countTerminalWrites(runLs)).toBe(0);
  });

  it('prints each dependency with its request and its locked version, path, or not installed', async () =>
  {
    const partial = lockfileFormat2Schema.parse({ formatVersion: 2, packages: { acme__file_path: lockedFilePath } });
    arrangeProjectFiles({ project: project, lockfile: partial });

    const result = getSpecValue(await runLs());

    expect(drawSpecResult(lsCommand, result)).toEqual({
      person: `
  Package           Requested           Locked
  @acme/file_path   path ../file_path   path ../file_path
  serde             ^1.2.0              not installed

  Next   b install
`,
      plain: `Package          Requested          Locked
@acme/file_path  path ../file_path  path ../file_path
serde            ^1.2.0             not installed
`,
    });
  });

  it('says so in one line when the project has no dependency', () =>
  {
    expect(drawSpecResult(lsCommand, { dependencies: [] })).toEqual({
      person: '\n  No dependencies\n',
      plain: 'No dependencies\n',
    });
  });

  it.each([
    { list: 'unsafeDependencies', range: '^1.2.0', isUnsafe: true },
    { list: 'failedProofDependencies', range: '1.2.3', isUnsafe: false },
  ])('lists the packages of $list among the others by name, each marked with its list', async (example) =>
  {
    const waivingProject: Project = {
      folderPath: '/project',
      manifest: projectManifestSchema.parse({
        ...project.manifest,
        dependencies: { acme__file_path: { path: '../file_path' } },
        [example.list]: { serde: example.range },
      }),
    };
    arrangeProjectFiles({ project: waivingProject, lockfile: lockfile });

    const result = getSpecValue(await runLs());

    expect(result.dependencies).toMatchObject([
      { name: 'acme__file_path', list: 'dependencies', isUnsafe: false },
      { name: 'serde', list: example.list, isUnsafe: example.isUnsafe },
    ]);
    const lines = drawSpecResult(lsCommand, result).person.trimEnd().split('\n');

    expect(lines.at(-1)).toBe(`  serde             ${example.range} (in ${example.list})   1.2.3`);
  });
});
