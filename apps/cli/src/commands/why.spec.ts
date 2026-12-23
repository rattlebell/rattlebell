import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { Lockfile } from '@rattlebell/contract/lockfile';

import { lockfileSchema } from '@rattlebell/contract/lockfile';
import { manifestSchema } from '@rattlebell/contract/manifest';

import type { Project } from '../lib/project.ts';

import { loadInstalledLockfile } from '../lib/lockfile.ts';
import { loadProject } from '../lib/project.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildRecordingSpecContext, countTerminalWrites } from '../testing/command-context.ts';
import { whyCommand } from './why.ts';

vi.mock('../lib/project.ts', () =>
{
  return { loadProject: vi.fn() };
});

vi.mock('../lib/lockfile.ts', () =>
{
  return { loadInstalledLockfile: vi.fn() };
});

const INTEGRITY = `sha256-${'A'.repeat(43)}=`;

const buildProject = (dependencies: Record<string, unknown>): Project =>
{
  return {
    folderPath: '/project',
    manifest: manifestSchema.parse({
      name: 'app',
      version: '1.0.0',
      description: 'An app.',
      license: 'MIT',
      dependencies: dependencies,
    }),
  };
};

const buildLockedRegistryPackage = (version: string, dependencies: string[]): Record<string, unknown> =>
{
  return { source: 'registry', version: version, integrity: INTEGRITY, dependencies: dependencies };
};

const project = buildProject({ serde: '^1.2.0', acme__file_path: { path: '../file_path' }, json: '^1.0.0' });

const lockedSerde = buildLockedRegistryPackage('1.2.3', ['itoa']);
const lockedFilePath = { source: 'path', path: '../file_path', dependencies: ['serde', 'text'] };
const lockedJson = buildLockedRegistryPackage('1.0.0', ['itoa', 'text']);
const lockedText = buildLockedRegistryPackage('2.0.3', ['itoa']);
const lockedItoa = buildLockedRegistryPackage('0.4.0', []);
const lockedStale = buildLockedRegistryPackage('3.0.0', []);

const lockfile: Lockfile = lockfileSchema.parse({
  formatVersion: 1,
  packages: {
    serde: lockedSerde,
    acme__file_path: lockedFilePath,
    json: lockedJson,
    text: lockedText,
    itoa: lockedItoa,
    stale: lockedStale,
  },
});

const arrangeProject = (params: {
  project: BellResult<Project>;
  lockfile: BellResult<Lockfile>;
}): void =>
{
  vi.mocked(loadProject).mockResolvedValue(params.project);
  vi.mocked(loadInstalledLockfile).mockResolvedValue(params.lockfile);
};

const arrangeInstalledProject = (): void =>
{
  arrangeProject({ project: { success: true, value: project }, lockfile: { success: true, value: lockfile } });
};

const runWhy = (positionals: string[]): ReturnType<typeof whyCommand.run> =>
{
  const spec = buildRecordingSpecContext({ cwd: '/project/src', answers: [] });

  return whyCommand.run({ options: {}, positionals: positionals }, spec.context);
};

const runWhyChainNames = async (positionals: string[]): Promise<string[][]> =>
{
  const result = getSpecValue(await runWhy(positionals));

  return result.chains.map((chain) => chain.map((link) => link.name));
};

describe('bell why', () =>
{
  beforeEach(() =>
  {
    vi.clearAllMocks();
  });

  it('answers every chain to the package with the locked entry of each link, and calls no route', async () =>
  {
    arrangeInstalledProject();
    const spec = buildRecordingSpecContext({ cwd: '/project/src', answers: [] });

    const outcome = await whyCommand.run({ options: {}, positionals: ['serde'] }, spec.context);

    expect(outcome).toEqual({
      success: true,
      value: {
        projectName: 'app',
        name: 'serde',
        locked: lockedSerde,
        list: 'dependencies',
        isUnsafe: false,
        chains: [
          [{ name: 'serde', locked: lockedSerde }],
          [{ name: 'acme__file_path', locked: lockedFilePath }, { name: 'serde', locked: lockedSerde }],
        ],
      },
    });
    expect(loadProject).toHaveBeenCalledWith('/project/src');
    expect(loadInstalledLockfile).toHaveBeenCalledWith('/project', 'bell why serde');
    expect(spec.requestedUrls).toEqual([]);
  });

  it('orders the chains shortest first, and chains of one length by their names', async () =>
  {
    arrangeInstalledProject();

    expect(await runWhyChainNames(['itoa'])).toEqual([
      ['json', 'itoa'],
      ['serde', 'itoa'],
      ['acme__file_path', 'serde', 'itoa'],
      ['acme__file_path', 'text', 'itoa'],
      ['json', 'text', 'itoa'],
    ]);
  });

  it('ends a chain at a package already on it, so a cycle in the lockfile ends', async () =>
  {
    const cyclicLockfile = lockfileSchema.parse({
      formatVersion: 1,
      packages: {
        left: buildLockedRegistryPackage('1.0.0', ['right']),
        right: buildLockedRegistryPackage('1.0.0', ['left', 'leaf']),
        leaf: buildLockedRegistryPackage('1.0.0', []),
      },
    });
    arrangeProject({
      project: { success: true, value: buildProject({ left: '^1.0.0' }) },
      lockfile: { success: true, value: cyclicLockfile },
    });

    expect(await runWhyChainNames(['leaf'])).toEqual([['left', 'right', 'leaf']]);
    expect(await runWhyChainNames(['left'])).toEqual([['left']]);
  });

  it('skips a direct dependency the lockfile holds no entry for', async () =>
  {
    arrangeProject({
      project: { success: true, value: buildProject({ serde: '^1.2.0', unlocked: '^1.0.0' }) },
      lockfile: { success: true, value: lockfile },
    });

    expect(await runWhyChainNames(['itoa'])).toEqual([['serde', 'itoa']]);
  });

  it('answers no chain for a package the lockfile holds but no dependency leads to', async () =>
  {
    arrangeInstalledProject();

    const outcome = await runWhy(['stale']);

    expect(outcome).toEqual({
      success: true,
      value: { projectName: 'app', name: 'stale', locked: lockedStale, list: null, isUnsafe: false, chains: [] },
    });
  });

  it.each([
    { list: 'unsafeDependencies', range: '^2.0.0', isUnsafe: true },
    { list: 'failedProofDependencies', range: '2.0.3', isUnsafe: false },
  ])('starts chains at $list of the root too, and names the list in the head line', async (example) =>
  {
    const waivingProject: Project = {
      folderPath: '/project',
      manifest: manifestSchema.parse({
        ...project.manifest,
        dependencies: { serde: '^1.2.0' },
        [example.list]: { text: example.range },
      }),
    };
    arrangeProject({ project: { success: true, value: waivingProject }, lockfile: { success: true, value: lockfile } });

    const result = getSpecValue(await runWhy(['text']));

    expect(result).toMatchObject({ list: example.list, isUnsafe: example.isUnsafe });
    expect(whyCommand.text(result)).toBe(
      `text 2.0.3 (in ${example.list}) is in the graph of app through 1 chain:
  app → text 2.0.3`,
    );
  });

  it.each([['@acme/file_path'], ['acme__file_path'], ['@Acme/File_Path']])(
    'reads the name %s as the crate acme__file_path',
    async (text) =>
    {
      arrangeInstalledProject();

      expect(await runWhyChainNames([text])).toEqual([['acme__file_path']]);
    },
  );

  it('answers not-in-graph for a name the lockfile does not hold', async () =>
  {
    arrangeInstalledProject();

    const error = getSpecError(await runWhy(['@acme/missing']));

    expect(error.code).toBe('not-in-graph');
    expect(error.message).toContain('@acme/missing');
    expect(error.message).toContain('/project');
    expect(error.fix).toContain('bell install');
    expect(error.fix).toContain('bell why @acme/missing');
  });

  it('answers not-in-graph for the name constructor, which Object.prototype holds and the lockfile does not', async () =>
  {
    arrangeInstalledProject();

    const error = getSpecError(await runWhy(['constructor']));

    expect(error.code).toBe('not-in-graph');
    expect(error.message).toContain('holds no package constructor');
  });

  it('answers the chain to a package named constructor that the lockfile holds', async () =>
  {
    const lockedDependent = buildLockedRegistryPackage('1.0.0', ['constructor']);
    const lockedConstructor = buildLockedRegistryPackage('2.1.0', []);
    arrangeProject({
      project: { success: true, value: buildProject({ json: '^1.0.0' }) },
      lockfile: {
        success: true,
        value: lockfileSchema.parse({
          formatVersion: 1,
          packages: { json: lockedDependent, constructor: lockedConstructor },
        }),
      },
    });

    const result = getSpecValue(await runWhy(['constructor']));

    expect(result.locked).toEqual(lockedConstructor);
    expect(result.chains).toEqual([
      [{ name: 'json', locked: lockedDependent }, { name: 'constructor', locked: lockedConstructor }],
    ]);
  });

  it.each([
    [[], 'none'],
    [['serde', 'json'], 'serde json'],
  ])('refuses %j as invalid-request with the usage before it reads the project', async (positionals, named) =>
  {
    arrangeInstalledProject();

    const outcome = await runWhy(positionals);
    const error = outcome.success ? null : outcome.error;

    expect(error?.code).toBe('invalid-request');
    expect(error?.message).toContain(named);
    expect(error?.fix).toContain('bell why <name>');
    expect(loadProject).not.toHaveBeenCalled();
  });

  it('refuses a name that is no package name as invalid-package-name', async () =>
  {
    arrangeInstalledProject();

    const outcome = await runWhy(['file-path']);

    expect(outcome.success ? null : outcome.error.code).toBe('invalid-package-name');
    expect(loadProject).not.toHaveBeenCalled();
  });

  it('passes on manifest-not-found outside a project', async () =>
  {
    const error = {
      code: 'manifest-not-found',
      message: 'No rattlebell.json in /elsewhere or above.',
      fix: 'Run bell init.',
    } as const;
    arrangeProject({ project: { success: false, error: error }, lockfile: { success: true, value: lockfile } });

    expect(await runWhy(['serde'])).toEqual({ success: false, error: error });
    expect(loadInstalledLockfile).not.toHaveBeenCalled();
  });

  it('passes on not-installed for a project without a lockfile', async () =>
  {
    const error = {
      code: 'not-installed',
      message: 'The project folder /project holds no rattlebell.lock.',
      fix: 'Run `bell install` in /project, then run `bell why serde` again.',
    } as const;
    arrangeProject({ project: { success: true, value: project }, lockfile: { success: false, error: error } });

    expect(await runWhy(['serde'])).toEqual({ success: false, error: error });
  });

  it('writes nothing to the terminal', async () =>
  {
    arrangeInstalledProject();

    expect(await countTerminalWrites(() => runWhy(['itoa']))).toBe(0);
  });

  describe('text', () =>
  {
    const runWhyText = async (name: string): Promise<string> =>
    {
      arrangeInstalledProject();

      return whyCommand.text(getSpecValue(await runWhy([name])));
    };

    it('prints each chain from the project, with the locked version or path of each package', async () =>
    {
      expect(await runWhyText('serde')).toBe(`serde 1.2.3 is in the graph of app through 2 chains, shortest first:
  app → serde 1.2.3
  app → @acme/file_path path ../file_path → serde 1.2.3`);
    });

    it('names one chain in the singular', async () =>
    {
      expect(await runWhyText('acme__file_path')).toBe(
        `@acme/file_path path ../file_path is in the graph of app through 1 chain:
  app → @acme/file_path path ../file_path`,
      );
    });

    it('says that no dependency leads to a package without a chain', async () =>
    {
      expect(await runWhyText('stale')).toBe(
        'stale 3.0.0 is in rattlebell.lock, but no dependency of app leads to it, so the next `bell install` removes it.',
      );
    });
  });
});
