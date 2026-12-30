import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';

import { lockfileFormat2Schema } from '@rattlebell/contract/lockfile';
import { projectManifestSchema } from '@rattlebell/contract/manifest';

import type { InstalledProjectFiles } from '../lib/project-files.ts';
import type { Project } from '../lib/project.ts';

import { loadInstalledProjectFiles } from '../lib/project-files.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildRecordingSpecContext, countTerminalWrites } from '../testing/command-context.ts';
import { drawSpecPlain, drawSpecResult } from '../testing/drawn-output.ts';
import { whyCommand } from './why.ts';

vi.mock('../lib/project-files.ts', () =>
{
  return { loadInstalledProjectFiles: vi.fn() };
});

const INTEGRITY = `sha256-${'A'.repeat(43)}=`;

const buildProject = (dependencies: Record<string, unknown>): Project =>
{
  return {
    folderPath: '/project',
    manifest: projectManifestSchema.parse({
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

const lockfile: LockfileFormat2 = lockfileFormat2Schema.parse({
  formatVersion: 2,
  packages: {
    serde: lockedSerde,
    acme__file_path: lockedFilePath,
    json: lockedJson,
    text: lockedText,
    itoa: lockedItoa,
    stale: lockedStale,
  },
});

const arrangeProjectFiles = (files: InstalledProjectFiles): void =>
{
  vi.mocked(loadInstalledProjectFiles).mockResolvedValue({ success: true, value: files });
};

const arrangeInstalledProject = (): void =>
{
  arrangeProjectFiles({ project: project, lockfile: lockfile });
};

const runWhy = (
  positionals: string[],
  shortest = false,
  limit: string | null = null,
): ReturnType<typeof whyCommand.run> =>
{
  const spec = buildRecordingSpecContext({ cwd: '/project/src', answers: [] });

  return whyCommand.run({ options: { shortest: shortest, limit: limit }, positionals: positionals }, spec.context);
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

    const outcome = await whyCommand.run(
      { options: { shortest: false, limit: null }, positionals: ['serde'] },
      spec.context,
    );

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
    expect(loadInstalledProjectFiles).toHaveBeenCalledWith('/project/src', 'bell why serde');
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

  it.each([1, 2, 3, 5, 6])('returns the first %i chains in the usual order and flags omitted chains', async (limit) =>
  {
    arrangeInstalledProject();
    const all = getSpecValue(await runWhy(['itoa']));
    const result = getSpecValue(await runWhy(['itoa'], false, String(limit)));

    expect(result).toEqual({
      ...all,
      limit: limit,
      hasMore: limit < all.chains.length,
      chains: all.chains.slice(0, limit),
    });
    expect(loadInstalledProjectFiles).toHaveBeenLastCalledWith('/project/src', `bell why itoa --limit ${limit}`);

    const { person, plain } = drawSpecResult(whyCommand, result);

    for (const text of [person, plain])
    {
      expect(text.includes('More chains')).toBe(limit < all.chains.length);
    }
  });

  it('keeps the limit for unreached entries and the retry command of a missing package', async () =>
  {
    arrangeInstalledProject();

    expect(getSpecValue(await runWhy(['stale'], false, '2'))).toMatchObject({ chains: [], limit: 2, hasMore: false });
    expect(getSpecError(await runWhy(['missing'], false, '2')).fix).toContain('bell why missing --limit 2');
  });

  it.each(['', '-2', '1.5', '0', 'NaN', '1000001'])(
    'rejects a limit of "%s" before reading the lockfile',
    async (limit) =>
    {
      expect(getSpecError(await runWhy(['itoa'], false, limit)).code).toBe('invalid-request');
      expect(loadInstalledProjectFiles).not.toHaveBeenCalled();
    },
  );

  it('takes either --limit or --shortest', async () =>
  {
    expect(getSpecError(await runWhy(['itoa'], true, '3')).message).toContain('--shortest');
    expect(loadInstalledProjectFiles).not.toHaveBeenCalled();
  });

  it('counts repeated edges in the same order as the full answer', async () =>
  {
    const packages = {
      start: buildLockedRegistryPackage('1.0.0', ['middle', 'middle']),
      middle: buildLockedRegistryPackage('1.0.0', ['right', 'left']),
      left: buildLockedRegistryPackage('1.0.0', ['leaf']),
      right: buildLockedRegistryPackage('1.0.0', ['leaf']),
      leaf: buildLockedRegistryPackage('1.0.0', []),
    };
    arrangeProjectFiles({
      project: buildProject({ start: '^1.0.0' }),
      lockfile: lockfileFormat2Schema.parse({ formatVersion: 2, packages: packages }),
    });

    const all = getSpecValue(await runWhy(['leaf']));
    const limited = getSpecValue(await runWhy(['leaf'], false, '2'));

    expect(limited.chains).toEqual(all.chains.slice(0, 2));
    expect(limited.hasMore).toBe(true);
  });

  it('stops after the first few of many equally short chains', async () =>
  {
    const packages: Record<string, unknown> = { leaf: buildLockedRegistryPackage('1.0.0', []) };
    const levels = 12;

    for (let index = 0; index < levels; index++)
    {
      const next = index + 1;
      const children = next === levels ? ['leaf'] : [`right${next}`, `left${next}`];
      packages[`left${index}`] = buildLockedRegistryPackage('1.0.0', children);
      packages[`right${index}`] = buildLockedRegistryPackage('1.0.0', children);
    }

    arrangeProjectFiles({
      project: buildProject({ right0: '^1.0.0', left0: '^1.0.0' }),
      lockfile: lockfileFormat2Schema.parse({ formatVersion: 2, packages: packages }),
    });

    const result = getSpecValue(await runWhy(['leaf'], false, '3'));

    expect(result.hasMore).toBe(true);
    expect(result.chains.map((chain) => chain.slice(-3).map((link) => link.name))).toEqual([
      ['left10', 'left11', 'leaf'],
      ['left10', 'right11', 'leaf'],
      ['right10', 'left11', 'leaf'],
    ]);
    expect(result.chains.slice(0, 1)).toEqual(getSpecValue(await runWhy(['leaf'], true)).chains);
  });

  it('finds and draws both branches after a long shared chain', async () =>
  {
    const names = Array.from({ length: 5000 }, (_, index) => `part${index}`);
    const packages: Record<string, unknown> = {
      left: buildLockedRegistryPackage('1.0.0', ['leaf']),
      right: buildLockedRegistryPackage('1.0.0', ['leaf']),
      leaf: buildLockedRegistryPackage('1.0.0', []),
    };

    for (const [index, name] of names.entries())
    {
      const next = names[index + 1];
      packages[name] = buildLockedRegistryPackage('1.0.0', next === undefined ? ['right', 'left'] : [next]);
    }

    arrangeProjectFiles({
      project: buildProject({ part0: '^1.0.0' }),
      lockfile: lockfileFormat2Schema.parse({ formatVersion: 2, packages: packages }),
    });

    const result = getSpecValue(await runWhy(['leaf']));
    const expected = ['left', 'right'].map((branch) => [...names, branch, 'leaf']);

    expect(result.chains.map((chain) => chain.map((link) => link.name))).toEqual(expected);
    const limited = getSpecValue(await runWhy(['leaf'], false, '1'));

    expect(limited.hasMore).toBe(true);
    expect(limited.chains.map((chain) => chain.map((link) => link.name))).toEqual(expected.slice(0, 1));
    const paths = expected.map((chain) => chain.map((name) => `${name} 1.0.0`).join(' → '));
    expect(drawSpecPlain((reader) => whyCommand.blocks(result, reader))).toBe(
      `leaf 1.0.0 is in the graph of app through 2 chains\napp → ${paths.join('\napp → ')}\n`,
    );
  });

  it('shows just the first shortest chain on request, including when several tie', async () =>
  {
    arrangeInstalledProject();

    const result = getSpecValue(await runWhy(['itoa'], true));
    const all = getSpecValue(await runWhy(['itoa']));

    expect(result).toEqual({ ...all, shortestOnly: true, chains: all.chains.slice(0, 1) });
    expect(drawSpecResult(whyCommand, result)).toEqual({
      person: `
  A shortest chain from app to itoa 0.4.0

  app
  └─ json 1.0.0
     └─ itoa 0.4.0
`,
      plain: `A shortest chain from app to itoa 0.4.0
app → json 1.0.0 → itoa 0.4.0
`,
    });
  });

  it('can select a direct path dependency or leave an unreached entry without a chain', async () =>
  {
    arrangeInstalledProject();

    const direct = getSpecValue(await runWhy(['@acme/file_path'], true));
    const stale = getSpecValue(await runWhy(['stale'], true));

    expect(direct.chains).toEqual([[{ name: 'acme__file_path', locked: lockedFilePath }]]);
    expect(stale).toMatchObject({ chains: [], shortestOnly: true });
    expect(drawSpecResult(whyCommand, stale).plain).toContain('no dependency of app leads to it');
  });

  it('ends a chain at a package already on it, so a cycle in the lockfile ends', async () =>
  {
    const cyclicLockfile = lockfileFormat2Schema.parse({
      formatVersion: 2,
      packages: {
        left: buildLockedRegistryPackage('1.0.0', ['right']),
        right: buildLockedRegistryPackage('1.0.0', ['left', 'leaf']),
        leaf: buildLockedRegistryPackage('1.0.0', []),
      },
    });
    arrangeProjectFiles({ project: buildProject({ left: '^1.0.0' }), lockfile: cyclicLockfile });

    expect(await runWhyChainNames(['leaf'])).toEqual([['left', 'right', 'leaf']]);
    expect(getSpecValue(await runWhy(['leaf'], true)).chains).toEqual(getSpecValue(await runWhy(['leaf'])).chains);
    expect(await runWhyChainNames(['left'])).toEqual([['left']]);
    const limited = getSpecValue(await runWhy(['leaf'], false, '1'));

    expect(limited.chains).toEqual(getSpecValue(await runWhy(['leaf'])).chains);
    expect(limited.hasMore).toBe(false);
  });

  it('finds a longer suffix when the shortest way to the target would revisit a package', async () =>
  {
    const packages = {
      first: buildLockedRegistryPackage('1.0.0', ['leaf', 'middle']),
      middle: buildLockedRegistryPackage('1.0.0', ['first', 'second']),
      second: buildLockedRegistryPackage('1.0.0', ['middle', 'third']),
      third: buildLockedRegistryPackage('1.0.0', ['last']),
      last: buildLockedRegistryPackage('1.0.0', ['leaf']),
      leaf: buildLockedRegistryPackage('1.0.0', []),
    };
    arrangeProjectFiles({
      project: buildProject({ first: '^1.0.0' }),
      lockfile: lockfileFormat2Schema.parse({ formatVersion: 2, packages: packages }),
    });

    const limited = getSpecValue(await runWhy(['leaf'], false, '2'));
    expect(limited.chains.map((chain) => chain.map((link) => link.name))).toEqual([
      ['first', 'leaf'],
      ['first', 'middle', 'second', 'third', 'last', 'leaf'],
    ]);
    expect(limited.hasMore).toBe(false);
  });

  it('skips a direct dependency the lockfile holds no entry for', async () =>
  {
    arrangeProjectFiles({ project: buildProject({ serde: '^1.2.0', unlocked: '^1.0.0' }), lockfile: lockfile });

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
      manifest: projectManifestSchema.parse({
        ...project.manifest,
        dependencies: { serde: '^1.2.0' },
        [example.list]: { text: example.range },
      }),
    };
    arrangeProjectFiles({ project: waivingProject, lockfile: lockfile });

    const result = getSpecValue(await runWhy(['text']));

    expect(result).toMatchObject({ list: example.list, isUnsafe: example.isUnsafe });
    expect(drawSpecResult(whyCommand, result).plain).toBe(
      `text 2.0.3 (in ${example.list}) is in the graph of app through 1 chain
app → text 2.0.3
`,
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

  it.each([
    ['@acme/missing'],
    // Object.prototype holds a member of this name.
    ['constructor'],
  ])('answers not-in-graph for the name %s, which the lockfile does not hold', async (name) =>
  {
    arrangeInstalledProject();

    const error = getSpecError(await runWhy([name]));

    expect(error.code).toBe('not-in-graph');
    expect(error.message).toContain(`holds no package ${name}`);
    expect(error.message).toContain('/project');
    expect(error.fix).toContain('bell install');
    expect(error.fix).toContain(`bell why ${name}`);
  });

  it('answers the chain to a package named constructor that the lockfile holds', async () =>
  {
    const lockedDependent = buildLockedRegistryPackage('1.0.0', ['constructor']);
    const lockedConstructor = buildLockedRegistryPackage('2.1.0', []);
    arrangeProjectFiles({
      project: buildProject({ json: '^1.0.0' }),
      lockfile: lockfileFormat2Schema.parse({
        formatVersion: 2,
        packages: { json: lockedDependent, constructor: lockedConstructor },
      }),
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
    expect(loadInstalledProjectFiles).not.toHaveBeenCalled();
  });

  it('refuses a name that is no package name as invalid-package-name', async () =>
  {
    arrangeInstalledProject();

    const outcome = await runWhy(['file-path']);

    expect(outcome.success ? null : outcome.error.code).toBe('invalid-package-name');
    expect(loadInstalledProjectFiles).not.toHaveBeenCalled();
  });

  it('passes on a failure of the project files', async () =>
  {
    const error = {
      code: 'not-installed',
      message: 'The project folder /project holds no rattlebell.lock.',
      fix: 'Run `bell install` in /project, then run `bell why serde` again.',
    } as const;
    vi.mocked(loadInstalledProjectFiles).mockResolvedValue({ success: false, error: error });

    expect(await runWhy(['serde'])).toEqual({ success: false, error: error });
  });

  it('writes nothing to the terminal', async () =>
  {
    arrangeInstalledProject();

    expect(await countTerminalWrites(() => runWhy(['itoa']))).toBe(0);
  });

  describe('blocks', () =>
  {
    const drawWhy = async (name: string): Promise<ReturnType<typeof drawSpecResult>> =>
    {
      arrangeInstalledProject();

      return drawSpecResult(whyCommand, getSpecValue(await runWhy([name])));
    };

    it('draw the chains as one tree from the project, and as one line each in the plain form', async () =>
    {
      expect(await drawWhy('itoa')).toEqual({
        person: `
  itoa 0.4.0 is in the graph of app through 5 chains

  app
  ├─ json 1.0.0
  │  ├─ itoa 0.4.0
  │  └─ text 2.0.3
  │     └─ itoa 0.4.0
  ├─ serde 1.2.3
  │  └─ itoa 0.4.0
  └─ @acme/file_path path ../file_path
     ├─ serde 1.2.3
     │  └─ itoa 0.4.0
     └─ text 2.0.3
        └─ itoa 0.4.0
`,
        plain: `itoa 0.4.0 is in the graph of app through 5 chains
app → json 1.0.0 → itoa 0.4.0
app → json 1.0.0 → text 2.0.3 → itoa 0.4.0
app → serde 1.2.3 → itoa 0.4.0
app → @acme/file_path path ../file_path → serde 1.2.3 → itoa 0.4.0
app → @acme/file_path path ../file_path → text 2.0.3 → itoa 0.4.0
`,
      });
    });

    it('say that no dependency leads to a package without a chain', async () =>
    {
      expect(await drawWhy('stale')).toEqual({
        person: `
  stale 3.0.0 is in rattlebell.lock, but no dependency of app leads to it
  The next b install removes it
`,
        plain: `stale 3.0.0 is in rattlebell.lock, but no dependency of app leads to it
The next \`bell install\` removes it
`,
      });
    });
  });
});
