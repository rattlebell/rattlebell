import { beforeEach, describe, expect, it } from 'vitest';

import type { LockedPackage } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';

import '../testing/dependency-command-mocks.ts';

import type { TreeResult } from './tree.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildRecordingSpecContext, countTerminalWrites } from '../testing/command-context.ts';
import {
  buildLockedRegistryPackage,
  buildSpecLockfile,
  buildSpecManifest,
  resetSpecWorld,
  specWorld,
} from '../testing/dependency-commands.ts';
import { drawSpecPlain, drawSpecResult } from '../testing/drawn-output.ts';
import { treeCommand } from './tree.ts';

const arrangeProject = (manifest: ProjectManifest, packages: Record<string, LockedPackage>): void =>
{
  specWorld.manifest = manifest;
  specWorld.lockfile = buildSpecLockfile(packages);
};

const lockedJson = buildLockedRegistryPackage('json', '1.0.0', ['itoa', 'text']);
const lockedText = buildLockedRegistryPackage('text', '2.0.3', ['itoa']);
const lockedItoa = buildLockedRegistryPackage('itoa', '0.4.0');
const lockedFilePath: LockedPackage = { source: 'path', path: '../file_path', dependencies: lockedJson.dependencies };

// Both direct dependencies lead to text, and text to itoa.
const arrangeInstalledProject = (): void =>
{
  arrangeProject(buildSpecManifest({ json: '^1.0.0', acme__file_path: { path: '../file_path' } }), {
    text: lockedText,
    json: lockedJson,
    itoa: lockedItoa,
    acme__file_path: lockedFilePath,
  });
};

const runTree = (depth: string | null = null, ...names: string[]): ReturnType<typeof treeCommand.run> =>
{
  const spec = buildRecordingSpecContext({ cwd: '/project/src', answers: [] });

  return treeCommand.run({ options: { depth: depth, dot: false, invert: false }, positionals: names }, spec.context);
};

const loadTree = async (depth: string | null = null): Promise<TreeResult> =>
{
  return getSpecValue(await runTree(depth));
};

const drawTree = async (depth: string | null = null): Promise<ReturnType<typeof drawSpecResult>> =>
{
  return drawSpecResult(treeCommand, await loadTree(depth));
};

describe('bell tree', () =>
{
  beforeEach(() =>
  {
    resetSpecWorld();
  });

  it('answers every package of the graph once by name, and calls no route', async () =>
  {
    arrangeInstalledProject();
    const spec = buildRecordingSpecContext({ cwd: '/project/src', answers: [] });

    const outcome = await treeCommand.run(
      { options: { depth: null, dot: false, invert: false }, positionals: [] },
      spec.context,
    );

    expect(outcome).toEqual({
      success: true,
      value: {
        projectName: 'app',
        depth: null,
        packages: [
          { name: 'acme__file_path', locked: lockedFilePath, list: 'dependencies' },
          { name: 'itoa', locked: lockedItoa, list: null },
          { name: 'json', locked: lockedJson, list: 'dependencies' },
          { name: 'text', locked: lockedText, list: null },
        ],
      },
    });
    expect(spec.requestedUrls).toEqual([]);
  });

  it('starts at an indirect dependency and keeps just the graph below it', async () =>
  {
    arrangeInstalledProject();
    const result = getSpecValue(await runTree(null, 'text'));

    expect(result).toEqual({
      projectName: 'app',
      rootName: 'text',
      depth: null,
      packages: [
        { name: 'itoa', locked: lockedItoa, list: null },
        { name: 'text', locked: lockedText, list: null },
      ],
    });
    expect(drawSpecResult(treeCommand, result)).toEqual({
      person: '\n  text 2.0.3\n  └─ itoa 0.4.0\n',
      plain: 'text 2.0.3 → itoa 0.4.0\n',
    });
    const leaf = getSpecValue(await runTree(null, 'itoa'));
    expect(drawSpecResult(treeCommand, leaf).plain).toBe('itoa 0.4.0\n');
  });

  it('counts levels from a scoped path dependency and keeps its whole graph in the answer', async () =>
  {
    arrangeInstalledProject();
    const result = getSpecValue(await runTree('1', '@acme/file_path'));

    expect(result.rootName).toBe('acme__file_path');
    expect(result.packages.map((entry) => entry.name)).toEqual(['acme__file_path', 'itoa', 'text']);
    expect(drawSpecResult(treeCommand, result).plain).toBe(
      '@acme/file_path path ../file_path → itoa 0.4.0\n'
        + '@acme/file_path path ../file_path → text 2.0.3 (1 dependency not shown)\n',
    );
    expect(getSpecValue(await runTree('1', 'acme__file_path'))).toEqual(result);
  });

  it('keeps waivers of the project and ends a cycle at the selected package', async () =>
  {
    arrangeProject(buildSpecManifest({ a: '^1.0.0' }, { unsafeDependencies: { b: '^2.0.0' } }), {
      a: buildLockedRegistryPackage('a', '1.0.0', ['b']),
      b: buildLockedRegistryPackage('b', '2.0.0', ['a']),
    });

    const result = getSpecValue(await runTree(null, 'b'));
    expect(drawSpecResult(treeCommand, result).plain).toBe(
      'b 2.0.0 (in unsafeDependencies) → a 1.0.0 → b 2.0.0 (in unsafeDependencies) (shown above)\n',
    );
  });

  it('shows a missing dependency reached through a locked one and no unrelated lockfile entry', async () =>
  {
    arrangeProject(buildSpecManifest({ json: '^1.0.0' }), { json: lockedJson, stale: lockedItoa });

    const missing = getSpecValue(await runTree(null, 'text'));
    expect(drawSpecResult(treeCommand, missing).plain).toBe('text not installed\n');
    expect(drawSpecResult(treeCommand, missing).person).toContain('b install');
    expect(getSpecError(await runTree(null, 'stale')).code).toBe('not-in-graph');
    expect(getSpecError(await runTree(null, 'constructor')).code).toBe('not-in-graph');
  });

  it('validates the name before reading a project and keeps the selected root in the install advice', async () =>
  {
    expect(getSpecError(await runTree(null, 'one', 'two')).code).toBe('invalid-request');
    expect(getSpecError(await runTree(null, 'bad-name')).code).toBe('invalid-package-name');
    expect(getSpecError(await runTree('2', 'acme__file_path')).fix).toContain('bell tree @acme/file_path --depth 2');
  });

  it('draws a long chain all the way to its last dependency in plain text', async () =>
  {
    const packages: Record<string, LockedPackage> = {};
    const names = Array.from({ length: 5000 }, (_, index) => `part${index}`);

    for (const [index, name] of names.entries())
    {
      const next = names[index + 1];
      packages[name] = buildLockedRegistryPackage(name, '1.0.0', next === undefined ? [] : [next]);
    }

    arrangeProject(buildSpecManifest({ part0: '^1.0.0' }), packages);
    const result = await loadTree();
    const text = drawSpecPlain((reader) => treeCommand.blocks(result, reader));

    expect(text).toBe(`app → ${names.map((name) => `${name} 1.0.0`).join(' → ')}\n`);
  });

  it('holds the whole graph also with a depth', async () =>
  {
    arrangeInstalledProject();

    const whole = await loadTree();

    expect(whole.packages).toHaveLength(4);
    expect(await loadTree('1')).toEqual({ ...whole, depth: 1 });
  });

  it('leaves out an entry of the lockfile no dependency leads to', async () =>
  {
    arrangeProject(buildSpecManifest({ itoa: '^0.4.0' }), {
      itoa: lockedItoa,
      stale: buildLockedRegistryPackage('stale', '3.0.0', ['itoa']),
    });

    expect((await loadTree()).packages).toEqual([{ name: 'itoa', locked: lockedItoa, list: 'dependencies' }]);
  });

  it('answers and draws a direct and an indirect dependency without an entry as not installed', async () =>
  {
    const lockedHttp = buildLockedRegistryPackage('http', '1.0.0', ['deep']);
    arrangeProject(buildSpecManifest({ http: '^1.0.0', unlocked: '^1.0.0' }), { http: lockedHttp });

    const result = await loadTree();

    expect(result.packages).toEqual([
      { name: 'deep', locked: null, list: null },
      { name: 'http', locked: lockedHttp, list: 'dependencies' },
      { name: 'unlocked', locked: null, list: 'dependencies' },
    ]);
    expect(drawSpecResult(treeCommand, result)).toEqual({
      person: `
  app
  ├─ http 1.0.0
  │  └─ deep not installed
  └─ unlocked not installed

  Next   b install
`,
      plain: `app → http 1.0.0 → deep not installed
app → unlocked not installed
`,
    });
  });

  it('reads a package named like a member of every object from its own entry alone', async () =>
  {
    const lockedConstructor = buildLockedRegistryPackage('constructor', '2.1.0');
    const manifest = buildSpecManifest({ constructor: '^2.0.0' });
    arrangeProject(manifest, { constructor: lockedConstructor });

    expect((await loadTree()).packages).toEqual([
      { name: 'constructor', locked: lockedConstructor, list: 'dependencies' },
    ]);

    arrangeProject(manifest, {});

    expect((await loadTree()).packages).toEqual([{ name: 'constructor', locked: null, list: 'dependencies' }]);
  });

  it.each([
    { list: 'unsafeDependencies', range: '^2.0.0' },
    { list: 'failedProofDependencies', range: '2.0.3' },
  ])('marks a package of $list at every place it stands', async (example) =>
  {
    arrangeProject(buildSpecManifest({ json: '^1.0.0' }, { [example.list]: { text: example.range } }), {
      json: lockedJson,
      text: lockedText,
      itoa: lockedItoa,
    });

    const result = await loadTree();

    expect(result.packages).toEqual([
      { name: 'itoa', locked: lockedItoa, list: null },
      { name: 'json', locked: lockedJson, list: 'dependencies' },
      { name: 'text', locked: lockedText, list: example.list },
    ]);
    expect(drawSpecResult(treeCommand, result).plain).toBe(
      `app → json 1.0.0 → itoa 0.4.0
app → json 1.0.0 → text 2.0.3 (in ${example.list}) → itoa 0.4.0
app → text 2.0.3 (in ${example.list}) (shown above)
`,
    );
  });

  it.each(['0', '-1', '1.5', 'two', ''])('refuses the depth "%s" before it reads the project', async (depth) =>
  {
    const error = getSpecError(await runTree(depth));

    expect(error.code).toBe('invalid-request');
    expect(error.message).toBe(`--depth takes a whole number of levels from 1 to 1000000, but got: ${depth}.`);
    expect(error.fix).toContain('bell tree [<name> [--invert]] [--depth <levels>]');
  });

  it('passes on a failure of the project files, which names the call with its depth', async () =>
  {
    const error = getSpecError(await runTree('2'));

    expect(error.code).toBe('not-installed');
    expect(error.fix).toContain('bell tree --depth 2');
  });

  it('writes nothing to the terminal', async () =>
  {
    arrangeInstalledProject();

    expect(await countTerminalWrites(() => runTree())).toBe(0);
  });

  describe('--dot', () =>
  {
    const loadDot = async (depth: string | null = null, ...names: string[]): Promise<TreeResult> =>
    {
      const spec = buildRecordingSpecContext({ cwd: '/project/src', answers: [] });
      const result = await treeCommand.run(
        { options: { depth: depth, dot: true, invert: false }, positionals: names },
        spec.context,
      );

      expect(spec.requestedUrls).toEqual([]);

      return getSpecValue(result);
    };

    it('draws each package once and keeps every edge to a shared dependency', async () =>
    {
      arrangeInstalledProject();
      const result = await loadDot();
      const dot = `digraph dependencies {
  rankdir=LR;
  node [shape=box];
  "." [label="app", penwidth=2];
  "." -> "acme__file_path";
  "." -> "json";
  "acme__file_path" [label="@acme/file_path path ../file_path"];
  "acme__file_path" -> "itoa";
  "acme__file_path" -> "text";
  "json" [label="json 1.0.0"];
  "json" -> "itoa";
  "json" -> "text";
  "itoa" [label="itoa 0.4.0"];
  "text" [label="text 2.0.3"];
  "text" -> "itoa";
}
`;

      expect(result).toEqual({ ...await loadTree(), dot: dot });
      expect(drawSpecResult(treeCommand, result)).toEqual({ person: dot, plain: dot });
    });

    it('counts levels from the named package and keeps the selected graph in JSON', async () =>
    {
      arrangeInstalledProject();
      const result = await loadDot('1', '@acme/file_path');

      expect(result.dot).toBe(`digraph dependencies {
  rankdir=LR;
  node [shape=box];
  "acme__file_path" [label="@acme/file_path path ../file_path", penwidth=2];
  "acme__file_path" -> "itoa";
  "acme__file_path" -> "text";
  "itoa" [label="itoa 0.4.0"];
  "text" [label="text 2.0.3 (1 dependency not shown)"];
}
`);
      expect(result).toEqual({ ...getSpecValue(await runTree('1', '@acme/file_path')), dot: result.dot });
    });

    it('counts a shared package at its nearest level and marks the list that waives its check', async () =>
    {
      arrangeProject(buildSpecManifest({ a: '^1.0.0' }, { unsafeDependencies: { p: '^1.0.0' } }), {
        a: buildLockedRegistryPackage('a', '1.0.0', ['p']),
        p: buildLockedRegistryPackage('p', '1.0.0', ['q']),
        q: buildLockedRegistryPackage('q', '1.0.0', ['r']),
        r: buildLockedRegistryPackage('r', '1.0.0'),
      });

      const result = await loadDot('3');

      expect(result.dot).toContain('"a" -> "p";');
      expect(result.dot).toContain('"p" [label="p 1.0.0 (in unsafeDependencies)"];');
      expect(result.dot).toContain('"q" -> "r";');
      expect(result.dot).not.toContain('not shown');
    });

    it('draws cycles and missing entries without printing install advice into the graph', async () =>
    {
      arrangeProject(buildSpecManifest({ a: '^1.0.0' }), {
        a: buildLockedRegistryPackage('a', '1.0.0', ['b']),
        b: buildLockedRegistryPackage('b', '1.0.0', ['a', 'missing']),
        stale: lockedItoa,
      });
      const result = await loadDot();
      const { plain, person } = drawSpecResult(treeCommand, result);

      expect(plain).toBe(person);
      expect(plain).toContain('"b" -> "a";');
      expect(plain).toContain('"missing" [label="missing not installed"];');
      expect(plain.match(/"a" -> "b";/gu)).toHaveLength(1);
      expect(plain).not.toContain('stale');
      expect(plain).not.toContain('b install');
    });

    it('quotes a path as a single label, including literal backslashes and double quotes', async () =>
    {
      arrangeProject(buildSpecManifest({ lib: { path: '../lib' } }), {
        lib: { source: 'path', path: '../a "demo"\\N\\dir\nline', dependencies: [] },
      });

      expect((await loadDot()).dot).toContain(String.raw`"lib" [label="lib path ../a \"demo\"\\N\\dir line"];`);
    });

    it('keeps the project node even without dependencies', async () =>
    {
      arrangeProject(buildSpecManifest({}), {});

      expect((await loadDot()).dot).toBe(`digraph dependencies {
  rankdir=LR;
  node [shape=box];
  "." [label="app", penwidth=2];
}
`);
    });
  });

  describe('--invert', () =>
  {
    const invert = (names: string[], depth: string | null = null, dot = false): ReturnType<typeof treeCommand.run> =>
    {
      const spec = buildRecordingSpecContext({ cwd: '/project/src', answers: [] });

      return treeCommand.run({ options: { depth: depth, dot: dot, invert: true }, positionals: names }, spec.context);
    };

    it('requires a single name before reading the project and keeps the direction in install advice', async () =>
    {
      expect(getSpecError(await invert([])).code).toBe('invalid-request');
      expect(getSpecError(await invert(['json', 'text'])).code).toBe('invalid-request');
      expect(getSpecError(await invert(['bad-name'])).code).toBe('invalid-package-name');
      expect(getSpecError(await invert(['acme__file_path'], '2', true)).fix)
        .toContain('bell tree @acme/file_path --invert --depth 2 --dot');
    });

    it('draws the packages that use a dependency up to the project, without changing locked entries', async () =>
    {
      arrangeInstalledProject();
      const result = getSpecValue(await invert(['text']));

      expect(result).toEqual({
        projectName: 'app',
        rootName: 'text',
        inverted: true,
        depth: null,
        packages: [
          { name: 'acme__file_path', locked: lockedFilePath, list: 'dependencies', dependents: [] },
          { name: 'json', locked: lockedJson, list: 'dependencies', dependents: [] },
          { name: 'text', locked: lockedText, list: null, dependents: ['acme__file_path', 'json'] },
        ],
      });
      expect(drawSpecResult(treeCommand, result)).toEqual({
        person: `
  text 2.0.3
  ├─ @acme/file_path path ../file_path
  │  └─ app
  └─ json 1.0.0
     └─ app
`,
        plain: `text 2.0.3 → @acme/file_path path ../file_path → app
text 2.0.3 → json 1.0.0 → app
`,
      });
      const direct = getSpecValue(await invert(['@acme/file_path']));

      expect(drawSpecResult(treeCommand, direct).plain).toBe('@acme/file_path path ../file_path → app\n');
      expect(getSpecValue(await invert(['acme__file_path']))).toEqual(direct);
    });

    it('counts levels towards the project and keeps the whole reverse graph in JSON', async () =>
    {
      arrangeInstalledProject();
      const short = getSpecValue(await invert(['itoa'], '1'));
      const full = getSpecValue(await invert(['itoa']));

      expect(short).toEqual({ ...full, depth: 1 });
      expect(drawSpecResult(treeCommand, short).plain).toBe(
        `itoa 0.4.0 → @acme/file_path path ../file_path (1 dependent not shown)
itoa 0.4.0 → json 1.0.0 (1 dependent not shown)
itoa 0.4.0 → text 2.0.3 (2 dependents not shown)
`,
      );
      const limited = getSpecValue(await invert(['itoa'], '1', true));

      expect(limited.dot).toContain('"text" [label="text 2.0.3 (2 dependents not shown)"];');
      expect(limited.dot).not.toContain('"."');
      expect(limited).toEqual({ ...short, dot: limited.dot });
      expect(drawSpecResult(treeCommand, full).plain).toBe(
        `itoa 0.4.0 → @acme/file_path path ../file_path → app
itoa 0.4.0 → json 1.0.0 → app
itoa 0.4.0 → text 2.0.3 → @acme/file_path path ../file_path (shown above)
itoa 0.4.0 → text 2.0.3 → json 1.0.0 (shown above)
`,
      );
    });

    it('reverses the edges in DOT with a separate node for the project and keeps its waivers', async () =>
    {
      arrangeProject(buildSpecManifest({ json: '^1.0.0' }, { unsafeDependencies: { text: '^2.0.0' } }), {
        text: lockedText,
        json: lockedJson,
        itoa: lockedItoa,
        stale: buildLockedRegistryPackage('stale', '1.0.0', ['text']),
      });

      const result = getSpecValue(await invert(['text'], null, true));

      expect(result.dot).toBe(`digraph dependencies {
  rankdir=LR;
  node [shape=box];
  "text" [label="text 2.0.3 (in unsafeDependencies)", penwidth=2];
  "text" -> ".";
  "text" -> "json";
  "." [label="app"];
  "json" [label="json 1.0.0"];
  "json" -> ".";
}
`);
      expect(result.packages.map((entry) => entry.name)).toEqual(['json', 'text']);
      expect(getSpecError(await invert(['stale'])).code).toBe('not-in-graph');
    });

    it('can start at a missing entry and stops at cycles even through packages named like object members', async () =>
    {
      arrangeProject(buildSpecManifest({ top: '^1.0.0' }), {
        top: buildLockedRegistryPackage('top', '1.0.0', ['constructor']),
        constructor: buildLockedRegistryPackage('constructor', '1.0.0', ['top', 'missing']),
      });

      const result = getSpecValue(await invert(['missing']));
      const drawn = drawSpecResult(treeCommand, result);

      expect(drawn.plain).toBe(
        `missing not installed → constructor 1.0.0 → top 1.0.0 → app
missing not installed → constructor 1.0.0 → top 1.0.0 → constructor 1.0.0 (shown above)
`,
      );
      expect(drawn.person).toContain('b install');
    });
  });

  describe('blocks', () =>
  {
    it('draw the graph from the project, and expand a package that comes again once', async () =>
    {
      arrangeInstalledProject();

      expect(await drawTree()).toEqual({
        person: `
  app
  ├─ @acme/file_path path ../file_path
  │  ├─ itoa 0.4.0
  │  └─ text 2.0.3
  │     └─ itoa 0.4.0
  └─ json 1.0.0
     ├─ itoa 0.4.0
     └─ text 2.0.3 (shown above)
`,
        plain: `app → @acme/file_path path ../file_path → itoa 0.4.0
app → @acme/file_path path ../file_path → text 2.0.3 → itoa 0.4.0
app → json 1.0.0 → itoa 0.4.0
app → json 1.0.0 → text 2.0.3 (shown above)
`,
      });
    });

    it('end a cycle at the package that stands above', async () =>
    {
      arrangeProject(buildSpecManifest({ left: '^1.0.0' }), {
        left: buildLockedRegistryPackage('left', '1.0.0', ['right']),
        right: buildLockedRegistryPackage('right', '1.0.0', ['leaf', 'left']),
        leaf: buildLockedRegistryPackage('leaf', '1.0.0'),
      });

      expect((await drawTree()).plain).toBe(
        `app → left 1.0.0 → right 1.0.0 → leaf 1.0.0
app → left 1.0.0 → right 1.0.0 → left 1.0.0 (shown above)
`,
      );
    });

    it('draw the direct dependencies alone with a depth of 1, each with the count it cuts', async () =>
    {
      arrangeInstalledProject();

      expect(await drawTree('1')).toEqual({
        person: `
  app
  ├─ @acme/file_path path ../file_path (2 dependencies not shown)
  └─ json 1.0.0 (2 dependencies not shown)
`,
        plain: `app → @acme/file_path path ../file_path (2 dependencies not shown)
app → json 1.0.0 (2 dependencies not shown)
`,
      });
    });

    it('cut a package at the last level at each place it stands while nothing above shows what it holds', async () =>
    {
      arrangeInstalledProject();

      expect((await drawTree('2')).plain).toBe(
        `app → @acme/file_path path ../file_path → itoa 0.4.0
app → @acme/file_path path ../file_path → text 2.0.3 (1 dependency not shown)
app → json 1.0.0 → itoa 0.4.0
app → json 1.0.0 → text 2.0.3 (1 dependency not shown)
`,
      );
    });

    it('draw the same as without a depth where it lies beyond the height of the graph', async () =>
    {
      arrangeInstalledProject();

      const whole = await drawTree();

      expect(await drawTree('3')).toEqual(whole);
      expect(await drawTree('1000000')).toEqual(whole);
    });

    it('expand a package that was cut before where it comes again with room below it', async () =>
    {
      arrangeProject(buildSpecManifest({ json: '^1.0.0', text: '^2.0.0' }), {
        json: lockedJson,
        text: lockedText,
        itoa: lockedItoa,
      });

      expect((await drawTree('2')).plain).toBe(
        `app → json 1.0.0 → itoa 0.4.0
app → json 1.0.0 → text 2.0.3 (1 dependency not shown)
app → text 2.0.3 → itoa 0.4.0
`,
      );
    });

    it('point above from the last level where the dependencies of the package stand there', async () =>
    {
      arrangeProject(buildSpecManifest({ text: '^2.0.0', yaml: '^1.0.0' }), {
        text: lockedText,
        itoa: lockedItoa,
        yaml: buildLockedRegistryPackage('yaml', '1.0.0', ['text']),
      });

      expect((await drawTree('2')).plain).toBe(
        `app → text 2.0.3 → itoa 0.4.0
app → yaml 1.0.0 → text 2.0.3 (shown above)
`,
      );
    });

    it('show every dependency within the limit when a shorter path comes later', async () =>
    {
      arrangeProject(buildSpecManifest({ a: '^1.0.0', p: '^1.0.0' }), {
        a: buildLockedRegistryPackage('a', '1.0.0', ['p']),
        p: buildLockedRegistryPackage('p', '1.0.0', ['q']),
        q: buildLockedRegistryPackage('q', '1.0.0', ['r']),
        r: buildLockedRegistryPackage('r', '1.0.0'),
      });

      expect(await drawTree('3')).toEqual({
        person: `
  app
  ├─ a 1.0.0
  │  └─ p 1.0.0 (shown below)
  └─ p 1.0.0
     └─ q 1.0.0
        └─ r 1.0.0
`,
        plain: `app → a 1.0.0 → p 1.0.0 (shown below)
app → p 1.0.0 → q 1.0.0 → r 1.0.0
`,
      });

      expect((await drawTree()).plain).toBe(
        `app → a 1.0.0 → p 1.0.0 → q 1.0.0 → r 1.0.0
app → p 1.0.0 (shown above)
`,
      );
    });

    it('expand at the shortest path from a named root once, even in a cycle', async () =>
    {
      arrangeProject(buildSpecManifest({ base: '^1.0.0' }), {
        base: buildLockedRegistryPackage('base', '1.0.0', ['a', 'p', 'z']),
        a: buildLockedRegistryPackage('a', '1.0.0', ['p']),
        p: buildLockedRegistryPackage('p', '1.0.0', ['q']),
        q: buildLockedRegistryPackage('q', '1.0.0', ['base', 'r']),
        r: buildLockedRegistryPackage('r', '1.0.0', ['s']),
        z: buildLockedRegistryPackage('z', '1.0.0', ['p']),
      });

      const result = getSpecValue(await runTree('3', 'base'));

      expect(drawSpecResult(treeCommand, result).plain).toBe(
        `base 1.0.0 → a 1.0.0 → p 1.0.0 (shown below)
base 1.0.0 → p 1.0.0 → q 1.0.0 → base 1.0.0 (shown above)
base 1.0.0 → p 1.0.0 → q 1.0.0 → r 1.0.0 (1 dependency not shown)
base 1.0.0 → z 1.0.0 → p 1.0.0 (shown above)
`,
      );
    });

    it('say so in one line when the project has no dependency', async () =>
    {
      arrangeProject(buildSpecManifest({}), {});

      expect(await drawTree()).toEqual({
        person: '\n  No dependencies\n',
        plain: 'No dependencies\n',
      });
    });
  });
});
