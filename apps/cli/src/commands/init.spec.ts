import type { ListedToolchain } from '@rattlebell/contract/listed-toolchains';

import type { FakeRegistrySpecContext } from '../testing/command-context.ts';
import type { SpecRelease } from '../testing/tarballs.ts';
import type { InitResult } from './init.ts';

import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { listFolderFilePaths } from '@rattlebell/archive/archive.fixtures';
import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { buildJsonAnswer, fakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import { compilerPinSchema } from '@rattlebell/contract/compilers';
import { buildSpecFoundationCompiler, SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  buildSpecVersionAdvisory,
} from '@rattlebell/contract/package-document.fixtures';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createManifest, loadManifest } from '../lib/project.ts';
import { createPackageStore } from '../lib/store.ts';
import { buildProjectScaffold } from '../scaffold/project-scaffold.ts';
import { getSpecError, getSpecValue, specWriteError } from '../testing/bell-result.ts';
import {
  buildFakeRegistrySpecContext,
  buildSpecCommandContextFromFetch,
  countTerminalWrites,
  listSpecNoticeTexts,
} from '../testing/command-context.ts';
import { specListedRelease } from '../testing/compiler-release.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { buildSpecCrateManifest, buildSpecRegistryEntry } from '../testing/project-crates.ts';
import { buildSpecReleaseTarball, serveSpecTarball } from '../testing/tarballs.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { initCommand } from './init.ts';

vi.mock('../lib/project.ts', { spy: true });

const TOOLCHAIN_LIST_ROUTE = 'GET /api/v1/toolchain-list';

const SCAFFOLD_PATHS = buildProjectScaffold({ name: packageNameSchema.parse('my_thing'), kind: 'library' })
  .files
  .map((file) => file.path);
const PROJECT_FILE_PATHS = ['rattlebell.json', 'rattlebell.lock'];

const newestPin = compilerPinSchema.parse('rattle-foundation@0.1.0-preview.4');
const newestWithoutProofKit: ListedToolchain = {
  ...specListedRelease,
  compiler: buildSpecFoundationCompiler('0.1.0-preview.4', 'd'.repeat(40)),
  archives: { ...specListedRelease.archives, proofKit: null },
};

const answerSpecToolchains = (toolchains: ListedToolchain[]): void =>
{
  fakeRegistry.answerRoute(TOOLCHAIN_LIST_ROUTE, [buildJsonAnswer(200, { toolchains: toolchains })]);
};

const buildSpecContext = async (cwd: string, env: Record<string, string> = {}): Promise<FakeRegistrySpecContext> =>
{
  return buildFakeRegistrySpecContext({
    cwd: cwd,
    env: env,
    store: createPackageStore(await createTemporaryFolder()),
  });
};

const runSpecInit = (
  spec: Pick<FakeRegistrySpecContext, 'context'>,
  input: { from: boolean; positionals: string[]; } = { from: false, positionals: [] },
): ReturnType<typeof initCommand.run> =>
{
  return initCommand.run({ options: { from: input.from }, positionals: input.positionals }, spec.context);
};

const createSpecProjectFolder = async (name: string): Promise<string> =>
{
  const folderPath = join(await createTemporaryFolder(), name);

  await mkdir(folderPath);

  return folderPath;
};

// Serves the document of a library and the tarball of each release, one published long ago when it names no time.
const publishSpecReleases = (name: string, releases: (SpecRelease & { publishedAt?: string; })[]): void =>
{
  const versions = releases.map((release) =>
  {
    const { integrity } = serveSpecTarball(buildSpecReleaseTarball(name, release));

    return buildSpecPackageVersion({
      publishedAt: '2025-01-01T00:00:00.000Z',
      ...release,
      name: name,
      integrity: integrity,
    });
  });

  fakeRegistry.answerRoute(`GET /api/v1/packages/${name}/document`, [
    buildJsonAnswer(200, buildSpecPackageDocumentFromVersions({ name: name, versions: versions })),
  ]);
  // An import also asks for the name within the scope of the owner.
  fakeRegistry.answerRoute(`GET /api/v1/packages/acme__${name}/document`, [
    buildJsonAnswer(404, { code: 'not-found', message: 'No such package.', fix: 'Name another.' }),
  ]);
};

// Without what bell keeps for itself below .rattlebell/.
const listSpecProjectFiles = async (folderPath: string): Promise<string[]> =>
{
  return (await listFolderFilePaths(folderPath)).filter((path) => !path.startsWith('.rattlebell/'));
};

const expectUnpinnedProject = async (folderPath: string, result: InitResult, reason: string): Promise<void> =>
{
  expect(result.rattle).toBeNull();
  expect(result.pinError?.message).toContain(reason);
  expect(result.installError).toBeNull();

  const drawn = drawSpecResult(initCommand, result);

  expect(drawn.plain).toContain(`warning  It pins no Rattle compiler yet
  ${result.pinError?.message}
  Run \`bell toolchain install\` later to set the pin
`);
  expect(drawn.person).toContain('Next   b toolchain install');
  expect(getSpecValue(await loadManifest(folderPath)).rattle).toBeNull();
  expect(await listSpecProjectFiles(folderPath)).toEqual([...SCAFFOLD_PATHS, ...PROJECT_FILE_PATHS].toSorted());
};

beforeEach(() =>
{
  fakeRegistry.reset();
  answerSpecToolchains([specListedRelease]);
});

describe('bell init in a folder without sources', () =>
{
  it('writes a library with its manifest, pinned to the newest release, and its lockfile', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const spec = await buildSpecContext(folderPath);
    const result = getSpecValue(await runSpecInit(spec));

    expect(result).toEqual({
      folderPath: folderPath,
      manifestPath: join(folderPath, 'rattlebell.json'),
      name: 'my_thing',
      version: '0.1.0',
      root: 'src/lib.rt',
      files: { written: [...SCAFFOLD_PATHS, ...PROJECT_FILE_PATHS], kept: [] },
      installError: null,
      youngFixes: [],
      waitingFixes: [],
      rattle: SPEC_PIN,
      hasProofKit: true,
      pinError: null,
      imported: null,
    });
    expect(drawSpecResult(initCommand, result).plain).toBe(`Created the project my_thing 0.1.0
  Compiler ${SPEC_PIN}
  Wrote ${[...SCAFFOLD_PATHS, ...PROJECT_FILE_PATHS].join(', ')}
`);
    expect(drawSpecResult(initCommand, result).person).toContain('Next   b check');
    expect(getSpecValue(await loadManifest(folderPath))).toMatchObject({
      name: 'my_thing',
      description: 'The package my_thing.',
      license: 'MIT',
      rattle: SPEC_PIN,
    });
    expect(await listSpecProjectFiles(folderPath)).toEqual([...SCAFFOLD_PATHS, ...PROJECT_FILE_PATHS].toSorted());
    // The install takes the list the pin came from.
    expect(fakeRegistry.requests).toHaveLength(1);
  });

  it('pins an older release with a proof kit before the newest one without', async () =>
  {
    answerSpecToolchains([newestWithoutProofKit, specListedRelease]);

    const result = getSpecValue(await runSpecInit(await buildSpecContext(await createSpecProjectFolder('my_thing'))));

    expect(result).toMatchObject({ rattle: SPEC_PIN, hasProofKit: true, installError: null });
  });

  it('pins the newest release and says that it cannot prove yet where none has a proof kit', async () =>
  {
    answerSpecToolchains([newestWithoutProofKit, {
      ...specListedRelease,
      archives: { ...specListedRelease.archives, proofKit: null },
    }]);

    const result = getSpecValue(await runSpecInit(await buildSpecContext(await createSpecProjectFolder('my_thing'))));

    expect(result).toMatchObject({ rattle: newestPin, hasProofKit: false, installError: null });

    const drawn = drawSpecResult(initCommand, result);

    expect(drawn.plain).toContain(`warning  The compiler it pins cannot prove yet
  The registry lists no proof kit for it, so it builds the project and proves nothing
  Once \`bell toolchain ls\` shows one, run \`bell toolchain install\`, which locks it, then \`bell check\`
`);
    expect(drawn.person).toContain('Next   b build');
    expect(drawn.person).not.toContain('b prove');
  });

  it('writes the lockfile also where CI is set', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const spec = await buildSpecContext(folderPath, { CI: 'true' });
    const result = getSpecValue(await runSpecInit(spec));

    expect(result.installError).toBeNull();
    expect(result.files.written).toContain('rattlebell.lock');
  });

  it('overwrites no file that stands there and says what to add to the .gitignore', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');

    await writeFolderFiles(folderPath, { 'README.md': 'my own text', '.gitignore': 'node_modules\n' });

    const result = getSpecValue(await runSpecInit(await buildSpecContext(folderPath)));

    expect(result.files.kept).toEqual(['.gitignore', 'README.md']);
    expect(await readFile(join(folderPath, 'README.md'), 'utf8')).toBe('my own text');
    expect(await readFile(join(folderPath, '.gitignore'), 'utf8')).toBe('node_modules\n');

    const { plain } = drawSpecResult(initCommand, result);

    expect(plain).toContain('  Left unchanged .gitignore, README.md\n');
    expect(plain).toContain('Add `.rattlebell/` to it');
  });

  it('writes nothing through a link', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const elsewherePath = await createTemporaryFolder();

    await symlink(elsewherePath, join(folderPath, '.github'));

    const result = getSpecValue(await runSpecInit(await buildSpecContext(folderPath)));

    expect(result.files.kept).toEqual(['.github']);
    expect(await readdir(elsewherePath)).toEqual([]);
  });

  it('writes a project without a pin when the registry lists no toolchain', async () =>
  {
    answerSpecToolchains([]);

    const folderPath = await createSpecProjectFolder('my_thing');
    const result = getSpecValue(await runSpecInit(await buildSpecContext(folderPath)));

    await expectUnpinnedProject(folderPath, result, 'The registry lists no toolchain');
  });

  it('writes a project without a pin when the registry does not answer', async () =>
  {
    fakeRegistry.answerRoute(TOOLCHAIN_LIST_ROUTE, [UNREACHABLE_ANSWER]);

    const folderPath = await createSpecProjectFolder('my_thing');
    const result = getSpecValue(await runSpecInit(await buildSpecContext(folderPath)));

    expect(result.pinError?.code).toBe('registry-unreachable');
    await expectUnpinnedProject(folderPath, result, result.pinError?.message ?? 'no reason');
  });

  it('keeps the project and says why when the install fails before the lockfile', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const filePath = join(await createTemporaryFolder(), 'a-file');

    await writeFile(filePath, '');

    const spec = buildFakeRegistrySpecContext({
      cwd: folderPath,
      store: createPackageStore(join(filePath, 'store')),
    });
    const result = getSpecValue(await runSpecInit(spec));

    expect(result.installError?.code).toBe('file-system-failed');
    expect(result.files.written).toEqual([...SCAFFOLD_PATHS, 'rattlebell.json']);
    expect(result).toMatchObject({ youngFixes: [], waitingFixes: [] });

    const drawn = drawSpecResult(initCommand, result);

    expect(drawn.plain).toContain(`warning  The install did not finish\n  ${result.installError?.message}\n`);
    expect(drawn.person).toContain('Next   b install');
  });

  it('names the lockfile among the written files also when the install fails behind it', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');

    await symlink(await createTemporaryFolder(), join(folderPath, '.rattlebell'));

    const result = getSpecValue(await runSpecInit(await buildSpecContext(folderPath)));

    expect(result.installError?.code).toBe('project-folder-linked');
    expect(result.files.written).toEqual([...SCAFFOLD_PATHS, ...PROJECT_FILE_PATHS]);
  });

  it('installs from a rattlebell.lock that stands there and never rewrites it', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const lockfileText = JSON.stringify({ formatVersion: 2, packages: { json: buildSpecRegistryEntry([]) } });

    await writeFolderFiles(folderPath, { 'rattlebell.lock': lockfileText });

    const result = getSpecValue(await runSpecInit(await buildSpecContext(folderPath)));

    expect(await readFile(join(folderPath, 'rattlebell.lock'), 'utf8')).toBe(lockfileText);
    expect(result.files).toEqual({ written: [...SCAFFOLD_PATHS, 'rattlebell.json'], kept: ['rattlebell.lock'] });
    expect(result.installError?.code).toBe('lockfile-frozen');
    expect(result.installError?.message).toContain('json is locked but no manifest reaches it');

    const drawn = drawSpecResult(initCommand, result);

    expect(drawn.plain).toContain('Run `bell install --no-frozen-lockfile` outside CI');
    expect(drawn.plain).not.toContain('Run `bell install` then');
    expect(drawn.person).toContain('Next   b install --no-frozen-lockfile');
  });

  it('ends whole when it runs again after the manifest could not be written', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');

    vi.mocked(createManifest).mockResolvedValueOnce({ success: false, error: specWriteError });

    expect(getSpecError(await runSpecInit(await buildSpecContext(folderPath)))).toEqual(specWriteError);
    expect(await listSpecProjectFiles(folderPath)).toEqual(SCAFFOLD_PATHS.toSorted());

    const result = getSpecValue(await runSpecInit(await buildSpecContext(folderPath)));

    expect(result.files).toEqual({ written: PROJECT_FILE_PATHS, kept: [] });
    expect(result.installError).toBeNull();
    expect(await listSpecProjectFiles(folderPath)).toEqual([...SCAFFOLD_PATHS, ...PROJECT_FILE_PATHS].toSorted());
  });
});

describe('bell init in a folder with sources', () =>
{
  it.each([
    { sourcePath: 'src/lib.rs', root: 'src/lib.rs' },
    { sourcePath: 'src/main.rt', root: 'src/main.rt' },
    { sourcePath: 'bins/serve/src/main.rt', root: 'src/lib.rt' },
    { sourcePath: 'crates/codec/src/lib.rt', root: 'src/lib.rt' },
  ])('writes the manifest with the root $root and the lockfile alone beside $sourcePath', async (sources) =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');

    await writeFolderFiles(folderPath, { [sources.sourcePath]: 'fn main() {}\n' });

    const result = getSpecValue(await runSpecInit(await buildSpecContext(folderPath)));

    expect(result.root).toBe(sources.root);
    expect(result.files).toEqual({ written: PROJECT_FILE_PATHS, kept: [] });
    expect(getSpecValue(await loadManifest(folderPath)).root).toBe(sources.root);
    expect(await listSpecProjectFiles(folderPath)).toEqual([sources.sourcePath, ...PROJECT_FILE_PATHS].toSorted());
  });
});

describe('bell init in a folder of another package', () =>
{
  const setUpOuterPackage = async (
    folderPath: string,
    manifestText: string,
  ): Promise<{ outerFolderPath: string; spec: FakeRegistrySpecContext; }> =>
  {
    const outerFolderPath = await createTemporaryFolder();

    await writeFolderFiles(outerFolderPath, {
      'rattlebell.json': manifestText,
      [`${folderPath}/src/lib.rt`]: 'fn main() {}\n',
    });

    return { outerFolderPath: outerFolderPath, spec: await buildSpecContext(join(outerFolderPath, folderPath)) };
  };

  const outerManifestText = JSON.stringify(buildSpecCrateManifest({ name: 'acme__http' }));

  it('says that an internal crate leaves its package, and leaves the manifest of that one alone', async () =>
  {
    const { outerFolderPath, spec } = await setUpOuterPackage('crates/codec', outerManifestText);

    expect(getSpecValue(await runSpecInit(spec)).name).toBe('codec');
    expect(listSpecNoticeTexts(spec.reportedEvents)).toEqual([
      expect.stringMatching(/^crates\/codec leaves @acme\/http .* name it codec .* in place of acme__http___codec\. /u),
    ]);
    expect(await readFile(join(outerFolderPath, 'rattlebell.json'), 'utf8')).toBe(outerManifestText);
  });

  it.each([
    { title: 'a folder that is no internal crate', folderPath: 'tools/codec', manifestText: outerManifestText },
    { title: 'a manifest that names no package', folderPath: 'crates/codec', manifestText: '{}' },
  ])('says nothing for $title', async ({ folderPath, manifestText }) =>
  {
    const { spec } = await setUpOuterPackage(folderPath, manifestText);

    getSpecValue(await runSpecInit(spec));

    expect(listSpecNoticeTexts(spec.reportedEvents)).toEqual([]);
  });

  it('says nothing where the folder does not become a package', async () =>
  {
    const { spec } = await setUpOuterPackage('crates/codec', outerManifestText);

    vi.mocked(createManifest).mockResolvedValueOnce({ success: false, error: specWriteError });

    expect(getSpecError(await runSpecInit(spec))).toEqual(specWriteError);
    expect(listSpecNoticeTexts(spec.reportedEvents)).toEqual([]);
  });
});

describe('bell init where a link stands in the place of a source', () =>
{
  it.each([
    { linkedPath: 'src', target: 'an empty folder', targetPath: 'empty' },
    { linkedPath: 'src', target: 'a folder with sources', targetPath: 'sources' },
    { linkedPath: 'src', target: 'a folder that is gone', targetPath: 'gone' },
    { linkedPath: 'src/lib.rt', target: 'a file', targetPath: 'sources/lib.rt' },
    { linkedPath: 'src/lib.rt', target: 'a file that is gone', targetPath: 'sources/gone.rt' },
  ])('writes nothing and asks no registry for $linkedPath linked to $target', async ({ linkedPath, targetPath }) =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const elsewherePath = await createTemporaryFolder();
    const linkPath = join(folderPath, linkedPath);

    await mkdir(join(elsewherePath, 'empty'));
    await writeFolderFiles(elsewherePath, { 'sources/lib.rt': 'fn main() {}\n' });
    await mkdir(dirname(linkPath), { recursive: true });
    await symlink(join(elsewherePath, targetPath), linkPath);

    const error = getSpecError(await runSpecInit(await buildSpecContext(folderPath)));

    expect(error.code).toBe('project-folder-linked');
    expect(error.message).toContain(linkPath);
    expect(await listSpecProjectFiles(folderPath)).toEqual([linkedPath]);
    expect(fakeRegistry.requests).toEqual([]);
  });
});

describe('bell init --from', () =>
{
  it('writes and installs the project of another tool without the files of a new one, and changes no file', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const foreignFiles = {
      'Rattle.json': JSON.stringify({ version: '0.3.0', crates: { app: { path: '.', deps: ['std', 'paths'] } } }),
      'rattle.toml': '[package]\ndescription = "An app."\nlicense = "MIT"\n',
      'src/main.rt': 'fn main() {}\n',
    };

    await writeFolderFiles(folderPath, foreignFiles);
    fakeRegistry.answerRoute('GET /api/v1/package-search', [
      buildJsonAnswer(200, { packages: [], similarPackages: [], nextCursor: null }),
    ]);

    const result = getSpecValue(await runSpecInit(await buildSpecContext(folderPath), { from: true, positionals: [] }));

    expect(result).toMatchObject({
      name: 'app',
      version: '0.3.0',
      root: 'src/main.rt',
      files: { written: PROJECT_FILE_PATHS, kept: [] },
      rattle: SPEC_PIN,
      installError: null,
      imported: {
        tool: 'cargo-rattle',
        readFiles: ['Rattle.json', 'rattle.toml'],
        libraryCrates: ['std'],
        undecidedDependencies: [{ crateName: 'paths', reason: 'no-owner-named' }],
      },
    });
    expect(getSpecValue(await loadManifest(folderPath))).toMatchObject({
      name: 'app',
      description: 'An app.',
      license: 'MIT',
      rattle: SPEC_PIN,
      dependencies: {},
    });
    expect(await listSpecProjectFiles(folderPath)).toEqual([...Object.keys(foreignFiles), ...PROJECT_FILE_PATHS]
      .toSorted());

    for (const [path, text] of Object.entries(foreignFiles))
    {
      expect(await readFile(join(folderPath, path), 'utf8')).toBe(text);
    }

    expect(drawSpecResult(initCommand, result).plain).toBe(`Created the project app 0.3.0
  Compiler ${SPEC_PIN}
  Wrote rattlebell.json, rattlebell.lock
Read Rattle.json, rattle.toml of cargo-rattle
Took 0 dependencies
  Part of the toolchain: std
warning  Left out until you decide: 1 dependency
  paths: the files name no owner on GitHub, and a name alone proves no package
`);
  });

  it('takes the young fix of an advisory, and names it and a fix that waits in both forms of its result', async () =>
  {
    const advisory = buildSpecVersionAdvisory();
    const folderPath = await createSpecProjectFolder('my_thing');

    // bits 1.0.1 is a young fix. paths 1.0.1 would be one, but needs a young version of text.
    publishSpecReleases('bits', [
      { version: '1.0.0', advisories: [advisory] },
      { version: '1.0.1', publishedAt: '2025-12-31T21:00:00.000Z' },
    ]);
    publishSpecReleases('paths', [
      { version: '1.0.0', advisories: [advisory] },
      { version: '1.0.1', publishedAt: '2025-12-31T21:00:00.000Z', dependencies: { text: '^1.1.0' } },
    ]);
    publishSpecReleases('text', [{ version: '1.0.0' }, { version: '1.1.0', publishedAt: '2025-12-31T22:00:00.000Z' }]);
    await writeFolderFiles(folderPath, {
      'maraca.toml': `[package]
name = "app"
version = "0.1.0"

[dependencies]
bits = { git = "https://github.com/acme/bits" }
paths = { git = "https://github.com/acme/paths", version = "1.0.0" }
`,
      'src/lib.rt': '',
    });

    const result = getSpecValue(await runSpecInit(await buildSpecContext(folderPath), { from: true, positionals: [] }));

    expect(getSpecValue(await loadManifest(folderPath)).dependencies).toEqual({ bits: '^1.0.1', paths: '^1.0.0' });
    expect(result).toMatchObject({
      installError: null,
      youngFixes: [{ name: 'bits', version: '1.0.1', ageMs: 10_800_000, closedAdvisories: [advisory] }],
      waitingFixes: [{ name: 'paths', version: '1.0.1', youngVersions: [{ name: 'text', version: '1.1.0' }] }],
    });

    const drawn = drawSpecResult(initCommand, result);

    expect(drawn.person).toContain(`
  ▲ Closes an advisory, but waits for the minimum release age: 1 package
    paths 1.0.1 closes RATTLEBELL-2026-0001 (high). An install takes it together with text 1.1.0,
    which is too young, from 2026-01-03T22:00:00.000Z, in 3 days.

  ▲ Skipped the minimum release age to close an advisory: 1 package
    bits 1.0.1, published 3 hours ago, closes RATTLEBELL-2026-0001 (high): A crafted path escapes
    the folder it is joined to.
`);
    expect(drawn.plain).toContain(`
warning  Closes an advisory, but waits for the minimum release age: 1 package
  paths 1.0.1 closes RATTLEBELL-2026-0001 (high). An install takes it together with text 1.1.0, which is too young, from 2026-01-03T22:00:00.000Z, in 3 days.
warning  Skipped the minimum release age to close an advisory: 1 package
  bits 1.0.1, published 3 hours ago, closes RATTLEBELL-2026-0001 (high): A crafted path escapes the folder it is joined to.
`);
  });

  it('writes nothing where a link stands in the place of the sources', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const elsewherePath = await createTemporaryFolder();

    await writeFolderFiles(elsewherePath, { 'main.rt': 'fn main() {}\n' });
    await writeFolderFiles(folderPath, { 'Rattle.json': '{"crates":{"app":{}}}' });
    await symlink(elsewherePath, join(folderPath, 'src'));

    const spec = await buildSpecContext(folderPath);
    const error = getSpecError(await runSpecInit(spec, { from: true, positionals: ['Rattle.json'] }));

    expect(error.code).toBe('project-folder-linked');
    expect(error.message).toContain(join(folderPath, 'src'));
    expect(await listSpecProjectFiles(folderPath)).toEqual(['Rattle.json', 'src']);
  });

  it.each([
    { from: false, positionals: ['Rattle.json'], problem: 'only behind --from' },
    { from: true, positionals: ['Rattle.json', 'BUILD'], problem: 'one file, but got: Rattle.json BUILD' },
  ])('refuses the arguments $positionals with --from as $from', async ({ from, positionals, problem }) =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const spec = await buildSpecContext(folderPath);
    const error = getSpecError(await runSpecInit(spec, { from: from, positionals: positionals }));

    expect(error.code).toBe('invalid-request');
    expect(error.message).toContain(problem);
    expect(error.fix).toContain('bell init [--from [<file>]]');
    expect(await readdir(folderPath)).toEqual([]);
    expect(fakeRegistry.requests).toEqual([]);
  });

  it.each([
    { positionals: [], problem: 'holds no project file' },
    { positionals: ['lib/Rattle.json'], problem: join('lib/Rattle.json') },
  ])('answers foreign-manifest-not-found for --from $positionals', async ({ positionals, problem }) =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const spec = await buildSpecContext(folderPath);
    const error = getSpecError(await runSpecInit(spec, { from: true, positionals: positionals }));

    expect(error.code).toBe('foreign-manifest-not-found');
    expect(error.message).toContain(problem);
    expect(error.fix).toContain('maraca.toml, Seed.toml, rattlery.json, Rattle.json, BUILD.bazel, BUILD');
    expect(await readdir(folderPath)).toEqual([]);
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('answers manifest-exists before it looks for a file', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');

    await writeFile(join(folderPath, 'rattlebell.json'), '{}');

    const spec = await buildSpecContext(folderPath);
    const error = getSpecError(await runSpecInit(spec, { from: true, positionals: ['nowhere/Rattle.json'] }));

    expect(error.code).toBe('manifest-exists');
  });
});

describe('bell init', () =>
{
  it('answers manifest-exists before it asks the registry, and leaves rattlebell.json unchanged', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const manifestPath = join(folderPath, 'rattlebell.json');
    const text = '{ "not": "a manifest" ';
    const spec = await buildSpecContext(folderPath);

    await writeFile(manifestPath, text);

    const error = getSpecError(await runSpecInit(spec));

    expect(error.code).toBe('manifest-exists');
    expect(error.message).toContain(manifestPath);
    expect(await readFile(manifestPath, 'utf8')).toBe(text);
    expect(fakeRegistry.requests).toEqual([]);
    expect(await readdir(folderPath)).toEqual(['rattlebell.json']);
  });

  it('writes no file beside a rattlebell.json that was written while the registry answered', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const manifestPath = join(folderPath, 'rattlebell.json');
    const context = buildSpecCommandContextFromFetch({
      cwd: folderPath,
      env: {},
      fetch: async (...request) =>
      {
        await writeFile(manifestPath, 'by hand');

        return fakeRegistry.fetch(...request);
      },
      report: () => undefined,
    });

    expect(getSpecError(await runSpecInit({ context: context })).code).toBe('manifest-exists');
    expect(await readFile(manifestPath, 'utf8')).toBe('by hand');
    expect(await readdir(folderPath)).toEqual(['rattlebell.json']);
  });

  it('answers manifest-exists for a rattlebell.json that appears right before its own', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');

    vi.mocked(createManifest).mockResolvedValueOnce({ success: true, value: 'exists' });

    expect(getSpecError(await runSpecInit(await buildSpecContext(folderPath))).code).toBe('manifest-exists');
  });

  it.skipIf(process.platform === 'win32')('creates no project in a folder named after a Windows device', async () =>
  {
    const folderPath = await createSpecProjectFolder('aux');
    const error = getSpecError(await runSpecInit(await buildSpecContext(folderPath)));

    expect(error.code).toBe('invalid-package-name');
    expect(error.message).toContain('aux');
    expect(await readdir(folderPath)).toEqual([]);
  });

  it('answers invalid-package-name for a folder whose name is no crate name and writes nothing', async () =>
  {
    const folderPath = await createSpecProjectFolder('My-Thing');
    const error = getSpecError(await runSpecInit(await buildSpecContext(folderPath)));

    expect(error.code).toBe('invalid-package-name');
    expect(error.fix).toContain('my_thing');
    expect(await readdir(folderPath)).toEqual([]);
  });

  it('reports what it waits for through context.report and writes nothing to the terminal', async () =>
  {
    const spec = await buildSpecContext(await createSpecProjectFolder('my_thing'));

    expect(await countTerminalWrites(() => runSpecInit(spec))).toBe(0);
    expect(new Set(spec.reportedEvents.map((event) => event.kind))).toEqual(new Set(['activity']));
  });
});
