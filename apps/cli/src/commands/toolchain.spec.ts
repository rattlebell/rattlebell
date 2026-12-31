import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { assert, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompilerPin } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { ImportedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';

import type { AskPerson, CommandContext, CommandEvent } from '../command.ts';
import type { CompilerStore } from '../lib/compiler-store.ts';
import type { OfflineRun } from '../lib/offline.ts';
import type { UnprovedLockedVersions } from '../resolve/locked-versions.ts';
import type { RegistryToolchains, ToolchainInstallResult } from './toolchain.ts';

import { buildBytesAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { compilerPinSchema } from '@rattlebell/contract/compilers';
import {
  buildSpecFoundationCompiler,
  SPEC_FOUNDATION_COMMIT,
  SPEC_FOUNDATION_VERSION,
  SPEC_PIN,
} from '@rattlebell/contract/compilers.fixtures';
import { getCompilerArchives } from '@rattlebell/contract/listed-toolchains';
import { buildSpecIntegrity, specBuiltToolchain } from '@rattlebell/contract/listed-toolchains.fixtures';
import { LOCKFILE_FILE_NAME, lockfileFormat2Schema } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { packageNameSchema } from '@rattlebell/contract/names';
import { buildCompilerArchivePath } from '@rattlebell/contract/registry-layout';
import { versionSchema } from '@rattlebell/contract/versions';

import { toLockedBuild } from '../lib/compiler-store.ts';
import { saveLockfile } from '../lib/lockfile.ts';
import { saveManifest } from '../lib/project.ts';
import { listUnprovedLockedVersions } from '../resolve/locked-versions.ts';
import { lockToolchains } from '../resolve/toolchain-lock.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildSpecCommandContextFromFetch, buildSpecPerson, listSpecNoticeTexts } from '../testing/command-context.ts';
import {
  SPEC_COMPILER_TEXT,
  specListedMacBuild,
  specListedRelease,
  specLockedMacBuild,
  specLockedRelease,
  specProofKitBytes,
} from '../testing/compiler-release.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { specOfflineRun } from '../testing/offline-run.ts';
import { buildSpecCrateManifest, buildSpecRegistryEntry } from '../testing/project-crates.ts';
import { serveSpecArchives, serveSpecToolchainList } from '../testing/served-answers.ts';
import { createTemporaryCompilerStore } from '../testing/temporary-compiler-store.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { toolchainInstallCommand, toolchainLsCommand } from './toolchain.ts';

// The rule for a locked version has its own spec; here only what the command makes of its answer counts.
vi.mock('../resolve/locked-versions.ts', () =>
{
  return { listUnprovedLockedVersions: vi.fn() };
});

vi.mock('../resolve/load-documents.ts', () =>
{
  return { loadAnsweredLockedVersions: vi.fn(() => Promise.resolve([])) };
});

vi.mock('./install.ts', () =>
{
  return { buildRunDocumentLoader: vi.fn() };
});

const LIST_PATH = '/api/v1/toolchain-list';

const OLDER_PIN = compilerPinSchema.parse('rattle-foundation@0.1.0-preview.2');
const UNKNOWN_PIN = compilerPinSchema.parse('rattle-foundation@0.0.1');

const NEWEST = specListedRelease;
const OLDER: ImportedToolchain = {
  ...specListedRelease,
  compiler: buildSpecFoundationCompiler('0.1.0-preview.2', 'a'.repeat(40)),
  importedAt: '2026-11-21T10:00:00.000Z',
};
const NEWEST_LOCKED: LockedCompilerToolchain = specLockedRelease;
const OLDER_LOCKED: LockedCompilerToolchain = { ...specLockedRelease, compiler: OLDER.compiler };

const MAC_TARGET = 'aarch64-darwin';
const NEWEST_MAC = specListedMacBuild;
const OLDER_MAC: ImportedToolchain = { ...NEWEST_MAC, compiler: { ...OLDER.compiler, target: MAC_TARGET } };
const NEWEST_MAC_LOCKED: LockedCompilerToolchain = specLockedMacBuild;
const OLDER_MAC_LOCKED: LockedCompilerToolchain = { ...specLockedMacBuild, compiler: OLDER_MAC.compiler };

const NOTHING_UNPROVED: UnprovedLockedVersions = { unproved: [], unchecked: [] };
const GEOMETRY = packageNameSchema.parse('geometry');
const GEOMETRY_UNPROVED: UnprovedLockedVersions = {
  unproved: [{ name: GEOMETRY, version: versionSchema.parse('1.0.0'), reason: { kind: 'unpublished' } }],
  unchecked: [{
    name: packageNameSchema.parse('shapes'),
    error: { code: 'registry-unreachable', message: 'No answer.', fix: 'Check the network.' },
  }],
};

const FROZEN_MODES: { label: string; frozen: boolean | null; env: Record<string, string>; }[] = [
  { label: '--frozen-lockfile', frozen: true, env: {} },
  { label: 'CI=true', frozen: null, env: { CI: 'true' } },
];

const removeProofKit = (toolchain: ImportedToolchain): ImportedToolchain =>
{
  return { ...toolchain, archives: { ...toolchain.archives, proofKit: null } };
};

// The same release as the registry lists it once it packed the build anew.
const newestPackedAnew: ImportedToolchain = {
  ...NEWEST,
  archives: { ...NEWEST.archives, build: { ...NEWEST.archives.build, integrity: buildSpecIntegrity('x') } },
};

const listRequestPaths = (): string[] =>
{
  return fakeRegistry.requests.map((request) => request.path);
};

type SpecWorld = {
  folderPath: string;
  storeRootPath: string;
  compilers: CompilerStore;
  events: CommandEvent[];
};

const setUpSpecWorld = async (): Promise<SpecWorld> =>
{
  const compilers = await createTemporaryCompilerStore();

  return {
    folderPath: await createTemporaryFolder(),
    storeRootPath: compilers.rootFolderPath,
    compilers: compilers,
    events: [],
  };
};

const writeManifest = async (world: SpecWorld, pin: CompilerPin | null, name = 'app'): Promise<void> =>
{
  getSpecValue(
    await saveManifest({
      folderPath: world.folderPath,
      manifest: buildSpecCrateManifest({ name: name, rattle: pin }),
    }),
  );
};

const writeLockfile = async (
  world: SpecWorld,
  toolchain: LockedCompilerToolchain | null,
  packageNames: string[] = [GEOMETRY],
  macToolchain: LockedCompilerToolchain | null = null,
): Promise<void> =>
{
  const graph = lockfileFormat2Schema.parse({
    formatVersion: 2,
    packages: Object.fromEntries(packageNames.map((name) => [name, buildSpecRegistryEntry([])])),
  });

  getSpecValue(
    await saveLockfile({
      projectFolderPath: world.folderPath,
      lockfile: lockToolchains(graph, { toolchain: toolchain, macToolchain: macToolchain }),
    }),
  );
};

const setUpProject = async (params: {
  pin: CompilerPin | null;
  // Left out, the project has no lockfile; null for one that locks no toolchain.
  locked?: LockedCompilerToolchain | null;
  // Counts beside a locked toolchain alone.
  lockedForMac?: LockedCompilerToolchain;
}): Promise<SpecWorld> =>
{
  const world = await setUpSpecWorld();
  await writeManifest(world, params.pin);

  if (params.locked !== undefined)
  {
    await writeLockfile(world, params.locked, [GEOMETRY], params.lockedForMac ?? null);
  }

  return world;
};

const buildSpecContext = (world: SpecWorld, env: Record<string, string> = {}): CommandContext =>
{
  return buildSpecCommandContextFromFetch({
    cwd: world.folderPath,
    env: env,
    fetch: fakeRegistry.fetch,
    compilers: world.compilers,
    report: (event) =>
    {
      world.events.push(event);
    },
  });
};

const runInstall = (world: SpecWorld, params: {
  positionals?: string[];
  target?: string;
  isProofKitWanted?: boolean;
  frozen?: boolean | null;
  env?: Record<string, string>;
  askPerson?: AskPerson;
  offline?: OfflineRun;
} = {}): Promise<BellResult<ToolchainInstallResult>> =>
{
  return toolchainInstallCommand.run(
    {
      options: {
        'target': params.target ?? null,
        'proof-kit': params.isProofKitWanted ?? false,
        'frozen-lockfile': params.frozen ?? null,
      },
      positionals: params.positionals ?? [],
    },
    {
      ...buildSpecContext(world, params.env),
      askPerson: params.askPerson ?? null,
      offline: params.offline ?? null,
    },
  );
};

const readProjectFile = async (world: SpecWorld, name: string): Promise<unknown> =>
{
  const parsed: unknown = JSON.parse(await readFile(join(world.folderPath, name), 'utf8'));

  return parsed;
};

const readProjectTexts = async (world: SpecWorld): Promise<(string | null)[]> =>
{
  return Promise.all([MANIFEST_FILE_NAME, LOCKFILE_FILE_NAME].map((name) =>
  {
    return readFile(join(world.folderPath, name), 'utf8').catch(() => null);
  }));
};

beforeEach(() =>
{
  fakeRegistry.reset();
  serveSpecToolchainList([specBuiltToolchain, NEWEST, OLDER]);

  [NEWEST, OLDER, NEWEST_MAC, OLDER_MAC].forEach(serveSpecArchives);

  vi.mocked(listUnprovedLockedVersions).mockReset().mockReturnValue(NOTHING_UNPROVED);
});

describe('toolchainInstallCommand', () =>
{
  it('installs the newest release into a project without a pin, and writes the pin and the lock entry', async () =>
  {
    const world = await setUpProject({ pin: null });

    const result = getSpecValue(await runInstall(world));

    expect(result).toEqual({
      toolchain: NEWEST_LOCKED,
      installed: true,
      proofKit: null,
      writtenFileNames: [MANIFEST_FILE_NAME, LOCKFILE_FILE_NAME],
      ...NOTHING_UNPROVED,
    });
    expect(drawSpecResult(toolchainInstallCommand, result)).toEqual({
      person: `
  ✓ ${SPEC_COMPILER_TEXT}     downloaded
  ✓ rattlebell.json and rattlebell.lock   written
`,
      plain: `${SPEC_COMPILER_TEXT}    downloaded
rattlebell.json and rattlebell.lock  written
`,
    });
    expect(await readProjectFile(world, MANIFEST_FILE_NAME)).toMatchObject({ rattle: SPEC_PIN });
    expect(await readProjectFile(world, LOCKFILE_FILE_NAME)).toEqual({
      formatVersion: 2,
      toolchain: NEWEST_LOCKED,
      packages: {},
    });
    expect(listRequestPaths()).toEqual([LIST_PATH, buildCompilerArchivePath(getCompilerArchives(NEWEST).build)]);
    expect(await world.compilers.has(toLockedBuild(NEWEST_LOCKED))).toBe(true);
    expect(await world.compilers.has(NEWEST_LOCKED)).toBe(false);
    expect(world.events).toEqual([
      { kind: 'activity', label: 'Reading the toolchains of the registry', progress: null },
      { kind: 'activity', label: `Downloading and unpacking the toolchain of ${SPEC_COMPILER_TEXT}`, progress: null },
    ]);
  });

  it('keeps the pin of the project and locks its toolchain', async () =>
  {
    const world = await setUpProject({ pin: OLDER_PIN });

    expect(getSpecValue(await runInstall(world)).toolchain).toEqual(OLDER_LOCKED);
    expect(await readProjectFile(world, MANIFEST_FILE_NAME)).toMatchObject({ rattle: OLDER_PIN });
    expect(await readProjectFile(world, LOCKFILE_FILE_NAME)).toMatchObject({ toolchain: OLDER_LOCKED });
  });

  it('rewrites the pin to the one given and keeps the locked packages', async () =>
  {
    const world = await setUpProject({ pin: OLDER_PIN, locked: OLDER_LOCKED });

    getSpecValue(await runInstall(world, { positionals: [SPEC_PIN] }));

    expect(await readProjectFile(world, MANIFEST_FILE_NAME)).toMatchObject({ rattle: SPEC_PIN });
    expect(await readProjectFile(world, LOCKFILE_FILE_NAME)).toMatchObject({
      toolchain: NEWEST_LOCKED,
      packages: { geometry: { version: '1.0.0' } },
    });
  });

  it('downloads nothing the store holds, and says so', async () =>
  {
    const world = await setUpProject({ pin: SPEC_PIN });
    await runInstall(world);
    fakeRegistry.requests.splice(0);

    const result = getSpecValue(await runInstall(world));

    expect(result.installed).toBe(false);
    expect(result.writtenFileNames).toEqual([]);
    expect(drawSpecResult(toolchainInstallCommand, result)).toEqual({
      person: `
  ✓ ${SPEC_COMPILER_TEXT}   in the store already
`,
      plain: `${SPEC_COMPILER_TEXT}  in the store already
`,
    });
    expect(listRequestPaths()).toEqual([]);
  });

  it('installs into the store alone outside a project', async () =>
  {
    const world = await setUpSpecWorld();

    expect(getSpecValue(await runInstall(world)).toolchain).toEqual(NEWEST_LOCKED);
    expect(await world.compilers.has(toLockedBuild(NEWEST_LOCKED))).toBe(true);
    expect(await readdir(world.folderPath)).toEqual([]);
  });

  it.each([
    { title: 'a commit', positionals: [SPEC_FOUNDATION_COMMIT] },
    { title: 'two pins', positionals: [SPEC_PIN, OLDER_PIN] },
  ])('refuses $title without a request', async (testCase) =>
  {
    const world = await setUpSpecWorld();

    const error = getSpecError(await runInstall(world, { positionals: testCase.positionals }));

    expect(error.code).toBe('invalid-request');
    expect(listRequestPaths()).toEqual([]);
  });

  it('answers toolchain-not-found when the registry lists only toolchains it built itself', async () =>
  {
    const world = await setUpProject({ pin: null });
    serveSpecToolchainList([specBuiltToolchain]);
    const before = await readProjectTexts(world);

    expect(getSpecError(await runInstall(world))).toEqual({
      code: 'toolchain-not-found',
      message: 'The registry lists no toolchain that bell can install yet.',
      fix: 'Run the command again once `bell toolchain ls` lists a toolchain.',
    });
    expect(await readProjectTexts(world)).toEqual(before);
  });

  it('names the newest release for a pin the registry does not list', async () =>
  {
    const world = await setUpProject({ pin: null });

    const error = getSpecError(await runInstall(world, { positionals: [UNKNOWN_PIN] }));

    expect(error.code).toBe('toolchain-not-found');
    expect(error.fix).toContain(`bell toolchain install ${SPEC_PIN}`);
  });

  it('answers integrity-mismatch for a lock entry the registry lists otherwise, and changes nothing', async () =>
  {
    const world = await setUpProject({
      pin: SPEC_PIN,
      locked: { ...NEWEST_LOCKED, buildIntegrity: buildSpecIntegrity('x') },
    });
    const before = await readProjectTexts(world);

    expect(getSpecError(await runInstall(world)).code).toBe('integrity-mismatch');
    expect(await readProjectTexts(world)).toEqual(before);
    expect(await readdir(world.storeRootPath)).toEqual([]);
  });

  it('writes no file when the archive holds other bytes than the registry lists', async () =>
  {
    const world = await setUpProject({ pin: null });
    const buildPath = buildCompilerArchivePath(getCompilerArchives(NEWEST).build);
    fakeRegistry.answerRoute(`GET ${buildPath}`, [buildBytesAnswer(200, specProofKitBytes)]);
    const before = await readProjectTexts(world);

    expect(getSpecError(await runInstall(world)).code).toBe('integrity-mismatch');
    expect(await readProjectTexts(world)).toEqual(before);
    expect(await world.compilers.has(toLockedBuild(NEWEST_LOCKED))).toBe(false);
  });
});

describe('toolchainInstallCommand --proof-kit', () =>
{
  it('installs the whole release', async () =>
  {
    const world = await setUpProject({ pin: SPEC_PIN });

    const result = getSpecValue(await runInstall(world, { isProofKitWanted: true }));

    expect(result).toMatchObject({
      installed: true,
      proofKit: { installed: true },
      writtenFileNames: [LOCKFILE_FILE_NAME],
    });
    expect(drawSpecResult(toolchainInstallCommand, result).plain).toBe(`${SPEC_COMPILER_TEXT}  downloaded
Proof kit                          downloaded
rattlebell.lock                    written
`);
    expect(await world.compilers.has(NEWEST_LOCKED)).toBe(true);
  });

  it('says apart what the store held and what it downloaded', async () =>
  {
    const world = await setUpProject({ pin: SPEC_PIN });
    await runInstall(world);

    const result = getSpecValue(await runInstall(world, { isProofKitWanted: true }));

    expect(result).toMatchObject({ installed: false, proofKit: { installed: true } });
    expect(drawSpecResult(toolchainInstallCommand, result).person).toBe(`
  ✓ ${SPEC_COMPILER_TEXT}   in the store already
  ✓ Proof kit                           downloaded
`);
  });

  it('answers proof-kit-not-found before it asks or downloads anything', async () =>
  {
    const world = await setUpProject({ pin: OLDER_PIN, locked: OLDER_LOCKED });
    serveSpecToolchainList([removeProofKit(NEWEST), OLDER]);
    vi.mocked(listUnprovedLockedVersions).mockReturnValue(GEOMETRY_UNPROVED);
    const person = buildSpecPerson('y');

    const error = getSpecError(
      await runInstall(world, { positionals: [SPEC_PIN], isProofKitWanted: true, askPerson: person.askPerson }),
    );

    expect(error.code).toBe('proof-kit-not-found');
    expect(error.fix).toContain(`bell toolchain install --proof-kit ${SPEC_PIN}`);
    expect(person.questions).toEqual([]);
    expect(listRequestPaths()).toEqual([LIST_PATH]);
  });

  it('locks a proof kit the registry lists by now for the locked build', async () =>
  {
    const world = await setUpProject({ pin: SPEC_PIN, locked: toLockedBuild(NEWEST_LOCKED) });

    getSpecValue(await runInstall(world, { isProofKitWanted: true }));

    expect(await readProjectFile(world, LOCKFILE_FILE_NAME)).toMatchObject({ toolchain: NEWEST_LOCKED });
  });

  it.each([{ isProofKitWanted: false }, { isProofKitWanted: true }])(
    'answers integrity-mismatch where the registry lists the proof kit beside another build than the locked one, with $isProofKitWanted',
    async ({ isProofKitWanted }) =>
    {
      const world = await setUpProject({ pin: SPEC_PIN, locked: toLockedBuild(NEWEST_LOCKED) });
      serveSpecToolchainList([removeProofKit(NEWEST)]);
      getSpecValue(await runInstall(world));
      const before = await readProjectTexts(world);
      serveSpecToolchainList([newestPackedAnew]);

      const error = getSpecError(await runInstall(world, { isProofKitWanted: isProofKitWanted }));

      expect(error.code).toBe('integrity-mismatch');
      expect(error.message).toContain(newestPackedAnew.archives.build.integrity);
      expect(await readProjectTexts(world)).toEqual(before);
    },
  );

  it('takes a toolchain the store holds under the hashes of the lockfile without a request, whatever the registry lists by now', async () =>
  {
    const world = await setUpProject({ pin: SPEC_PIN });
    getSpecValue(await runInstall(world, { isProofKitWanted: true }));
    serveSpecToolchainList([newestPackedAnew]);
    fakeRegistry.requests.splice(0);

    expect(getSpecValue(await runInstall(world, { isProofKitWanted: true }))).toMatchObject({
      toolchain: NEWEST_LOCKED,
      installed: false,
      proofKit: { installed: false },
    });
    expect(listRequestPaths()).toEqual([]);
  });
});

describe('toolchainInstallCommand --target aarch64-darwin', () =>
{
  beforeEach(() =>
  {
    serveSpecToolchainList([specBuiltToolchain, NEWEST_MAC, NEWEST, OLDER]);
  });

  it('locks the toolchain of a Mac beside the one of the pin, and downloads it alone', async () =>
  {
    const world = await setUpProject({ pin: SPEC_PIN, locked: NEWEST_LOCKED });

    const result = getSpecValue(await runInstall(world, { target: MAC_TARGET }));

    expect(result).toEqual({
      toolchain: NEWEST_MAC_LOCKED,
      installed: true,
      proofKit: null,
      writtenFileNames: [LOCKFILE_FILE_NAME],
      ...NOTHING_UNPROVED,
    });
    expect(await readProjectFile(world, LOCKFILE_FILE_NAME)).toMatchObject({
      formatVersion: 3,
      toolchain: NEWEST_LOCKED,
      macToolchain: NEWEST_MAC_LOCKED,
      packages: { geometry: { version: '1.0.0' } },
    });
    expect(listRequestPaths()).toEqual([LIST_PATH, buildCompilerArchivePath(getCompilerArchives(NEWEST_MAC).build)]);
    expect(await world.compilers.has(toLockedBuild(NEWEST_MAC_LOCKED))).toBe(true);
    expect(await world.compilers.has(toLockedBuild(NEWEST_LOCKED))).toBe(false);
    expect(drawSpecResult(toolchainInstallCommand, result)).toEqual({
      person: `
  ✓ ${SPEC_COMPILER_TEXT} for macOS on Apple silicon   downloaded
  ✓ rattlebell.lock                                                written

  What it builds is tested, not proved
`,
      plain: `${SPEC_COMPILER_TEXT} for macOS on Apple silicon  downloaded
rattlebell.lock                                               written
What it builds is tested, not proved
`,
    });
  });

  it('pins the newest release that has one in a project without a pin', async () =>
  {
    const world = await setUpProject({ pin: null });
    serveSpecToolchainList([NEWEST, OLDER, OLDER_MAC]);

    getSpecValue(await runInstall(world, { target: MAC_TARGET }));

    expect(await readProjectFile(world, MANIFEST_FILE_NAME)).toMatchObject({ rattle: OLDER_PIN });
    expect(await readProjectFile(world, LOCKFILE_FILE_NAME)).toMatchObject({
      toolchain: OLDER_LOCKED,
      macToolchain: OLDER_MAC_LOCKED,
    });
  });

  it.each([
    { title: 'for the pin', pin: OLDER_PIN, toolchains: [NEWEST_MAC, NEWEST, OLDER], otherPin: SPEC_PIN },
    { title: 'at all', pin: null, toolchains: [NEWEST, OLDER], otherPin: null },
  ])('changes nothing while the registry lists none $title', async (testCase) =>
  {
    const world = await setUpProject({ pin: testCase.pin });
    serveSpecToolchainList(testCase.toolchains);
    const before = await readProjectTexts(world);

    const error = getSpecError(await runInstall(world, { target: MAC_TARGET }));

    expect(error.code).toBe('toolchain-not-found');
    expect(error.fix.includes(`--target aarch64-darwin ${testCase.otherPin}`)).toBe(testCase.otherPin !== null);
    expect(await readProjectTexts(world)).toEqual(before);
    expect(listRequestPaths()).toEqual([LIST_PATH]);
  });

  it.each([
    { title: 'a proof kit, which no Mac uses', target: MAC_TARGET, isProofKitWanted: true },
    { title: 'a target bell does not know', target: 'arm64-macos', isProofKitWanted: false },
  ])('refuses $title, without a request', async (testCase) =>
  {
    const world = await setUpProject({ pin: SPEC_PIN });

    expect(getSpecError(await runInstall(world, testCase)).code).toBe('invalid-request');
    expect(listRequestPaths()).toEqual([]);
  });

  it('repeats the target in the command that asks once more', async () =>
  {
    vi.mocked(listUnprovedLockedVersions).mockReturnValue(GEOMETRY_UNPROVED);
    const world = await setUpProject({ pin: OLDER_PIN, locked: OLDER_LOCKED });

    const error = getSpecError(
      await runInstall(world, {
        positionals: [SPEC_PIN],
        target: MAC_TARGET,
        askPerson: buildSpecPerson('n').askPerson,
      }),
    );

    expect(error.fix).toContain(`\`bell toolchain install --target aarch64-darwin ${SPEC_PIN}\``);
  });

  it('installs what the lockfile locks for a Mac where it is frozen', async () =>
  {
    const world = await setUpProject({ pin: OLDER_PIN, locked: OLDER_LOCKED, lockedForMac: OLDER_MAC_LOCKED });
    serveSpecToolchainList([OLDER_MAC, OLDER]);
    const before = await readProjectTexts(world);

    expect(getSpecValue(await runInstall(world, { target: MAC_TARGET, frozen: true })).toolchain)
      .toEqual(OLDER_MAC_LOCKED);
    expect(await readProjectTexts(world)).toEqual(before);
  });

  it('answers lockfile-frozen where the lockfile locks none for a Mac', async () =>
  {
    const world = await setUpProject({ pin: SPEC_PIN, locked: NEWEST_LOCKED });

    expect(getSpecError(await runInstall(world, { target: MAC_TARGET, frozen: true }))).toEqual({
      code: 'lockfile-frozen',
      message:
        `rattlebell.lock locks no toolchain ${SPEC_PIN} for macOS on Apple silicon, and a frozen install never writes one.`,
      fix:
        'Run `bell toolchain install --target aarch64-darwin --no-frozen-lockfile` outside CI to write rattlebell.lock, then commit rattlebell.json and the new rattlebell.lock.',
    });
    expect(listRequestPaths()).toEqual([]);
  });
});

describe('toolchainInstallCommand in a project that locks a toolchain for a Mac', () =>
{
  it('locks the one of the new pin too, and downloads the other alone', async () =>
  {
    const world = await setUpProject({ pin: OLDER_PIN, locked: OLDER_LOCKED, lockedForMac: OLDER_MAC_LOCKED });
    serveSpecToolchainList([NEWEST_MAC, NEWEST, OLDER]);

    getSpecValue(await runInstall(world, { positionals: [SPEC_PIN] }));

    expect(await readProjectFile(world, LOCKFILE_FILE_NAME)).toMatchObject({
      toolchain: NEWEST_LOCKED,
      macToolchain: NEWEST_MAC_LOCKED,
    });
    expect(await world.compilers.has(toLockedBuild(NEWEST_MAC_LOCKED))).toBe(false);
    expect(listSpecNoticeTexts(world.events)).toEqual([]);
  });

  it('gives it up where the registry lists none for the new pin, and says so', async () =>
  {
    const world = await setUpProject({ pin: OLDER_PIN, locked: OLDER_LOCKED, lockedForMac: OLDER_MAC_LOCKED });

    getSpecValue(await runInstall(world, { positionals: [SPEC_PIN] }));

    expect(await readProjectFile(world, LOCKFILE_FILE_NAME)).toEqual({
      formatVersion: 2,
      toolchain: NEWEST_LOCKED,
      packages: { geometry: buildSpecRegistryEntry([]) },
    });
    expect(listSpecNoticeTexts(world.events)).toEqual([
      `The registry lists no toolchain of ${SPEC_COMPILER_TEXT} for macOS on Apple silicon, so rattlebell.lock locks none any more.`,
    ]);
  });

  it('keeps it when the manifest lost its pin meanwhile', async () =>
  {
    const world = await setUpProject({ pin: null, locked: NEWEST_LOCKED, lockedForMac: NEWEST_MAC_LOCKED });

    getSpecValue(await runInstall(world));

    expect(await readProjectFile(world, LOCKFILE_FILE_NAME)).toMatchObject({ macToolchain: NEWEST_MAC_LOCKED });
  });
});

describe('toolchainInstallCommand with a frozen lockfile', () =>
{
  it.each(FROZEN_MODES)('installs what the lockfile locks with $label and changes no file', async (mode) =>
  {
    const world = await setUpProject({ pin: OLDER_PIN, locked: OLDER_LOCKED });
    const before = await readProjectTexts(world);

    const result = getSpecValue(await runInstall(world, { ...mode, isProofKitWanted: true }));

    expect(result.toolchain).toEqual(OLDER_LOCKED);
    expect(await world.compilers.has(OLDER_LOCKED)).toBe(true);
    expect(await readProjectTexts(world)).toEqual(before);
  });

  it.each([
    {
      title: 'no pin',
      pin: null,
      locked: NEWEST_LOCKED,
      positionals: [],
      message: 'rattlebell.json pins no toolchain, and a frozen install never writes a pin.',
    },
    {
      title: 'no locked toolchain',
      pin: SPEC_PIN,
      locked: null,
      positionals: [],
      message: 'rattlebell.lock locks no toolchain, and a frozen install never writes one.',
    },
    {
      title: 'another locked toolchain',
      pin: OLDER_PIN,
      locked: NEWEST_LOCKED,
      positionals: [],
      message: `rattlebell.json pins ${OLDER_PIN}, but rattlebell.lock locks ${SPEC_COMPILER_TEXT}.`,
    },
    {
      title: 'an argument that names another',
      pin: SPEC_PIN,
      locked: NEWEST_LOCKED,
      positionals: [OLDER_PIN],
      message:
        `The argument names ${OLDER_PIN}, but rattlebell.lock locks ${SPEC_COMPILER_TEXT}, and a frozen install never changes it.`,
    },
  ])('answers lockfile-frozen for $title', async (testCase) =>
  {
    const world = await setUpProject({ pin: testCase.pin, locked: testCase.locked });

    const error = getSpecError(await runInstall(world, { frozen: true, positionals: testCase.positionals }));

    expect(error).toMatchObject({ code: 'lockfile-frozen', message: testCase.message });
    expect(listRequestPaths()).toEqual([]);
  });

  it('writes the files with --no-frozen-lockfile in CI', async () =>
  {
    const world = await setUpProject({ pin: null });

    getSpecValue(await runInstall(world, { frozen: false, env: { CI: 'true' } }));

    expect(await readProjectFile(world, MANIFEST_FILE_NAME)).toMatchObject({ rattle: SPEC_PIN });
  });
});

describe('toolchainInstallCommand on a change of the pin', () =>
{
  const setUpPinChange = async (): Promise<SpecWorld> =>
  {
    vi.mocked(listUnprovedLockedVersions).mockReturnValue(GEOMETRY_UNPROVED);

    return setUpProject({ pin: OLDER_PIN, locked: OLDER_LOCKED });
  };

  it.each(['y', 'yes', ' YES '])('names the packages it leaves unproved and goes on with "%s"', async (answer) =>
  {
    const world = await setUpPinChange();
    const person = buildSpecPerson(answer);

    const result = getSpecValue(
      await runInstall(world, { positionals: [SPEC_PIN], askPerson: person.askPerson }),
    );

    expect(result).toMatchObject(GEOMETRY_UNPROVED);
    expect(person.questions).toEqual([
      `
  ▲ 2 locked packages are not known to be proved with ${SPEC_COMPILER_TEXT}

    geometry 1.0.0 (unpublished)
    shapes (unknown, because its document did not load)

    The next b install moves them to versions proved with it and fails where there is none. It
    leaves those of failedProofDependencies and unsafeDependencies as they are, but fails on one of
    unsafeDependencies that was refused with it, unless its range holds another version, and on one
    of failedProofDependencies that the platform cannot check with it.
Change the pin of the project to ${SPEC_PIN}? [y/N]`,
    ]);
    expect(vi.mocked(listUnprovedLockedVersions)).toHaveBeenCalledWith({ locked: [], compiler: NEWEST.compiler });
    // The question says it already.
    expect(listSpecNoticeTexts(world.events)).toEqual([]);
    expect(await readProjectFile(world, MANIFEST_FILE_NAME)).toMatchObject({ rattle: SPEC_PIN });
  });

  it.each(['n', '', 'yes please', null])('changes and downloads nothing with "%s"', async (answer) =>
  {
    const world = await setUpPinChange();
    const before = await readProjectTexts(world);

    const error = getSpecError(
      await runInstall(world, { positionals: [SPEC_PIN], askPerson: buildSpecPerson(answer).askPerson }),
    );

    expect(error.code).toBe('confirmation-required');
    expect(await readProjectTexts(world)).toEqual(before);
    expect(listRequestPaths()).toEqual([LIST_PATH]);
  });

  it('goes on without a person, and still names the packages', async () =>
  {
    const world = await setUpPinChange();

    expect(getSpecValue(await runInstall(world, { positionals: [SPEC_PIN] }))).toMatchObject(GEOMETRY_UNPROVED);
    expect(listSpecNoticeTexts(world.events)).toEqual([
      `warning  2 locked packages are not known to be proved with ${SPEC_COMPILER_TEXT}
  geometry 1.0.0 (unpublished)
  shapes (unknown, because its document did not load)
  The next \`bell install\` moves them to versions proved with it and fails where there is none. It leaves those of failedProofDependencies and unsafeDependencies as they are, but fails on one of unsafeDependencies that was refused with it, unless its range holds another version, and on one of failedProofDependencies that the platform cannot check with it.`,
    ]);
    expect(await readProjectFile(world, MANIFEST_FILE_NAME)).toMatchObject({ rattle: SPEC_PIN });
  });

  it('judges and asks nothing while the pin stays', async () =>
  {
    const world = await setUpPinChange();
    const person = buildSpecPerson('n');

    expect(getSpecValue(await runInstall(world, { askPerson: person.askPerson }))).toMatchObject(NOTHING_UNPROVED);
    expect(person.questions).toEqual([]);
    expect(vi.mocked(listUnprovedLockedVersions)).not.toHaveBeenCalled();
  });

  it('keeps an edit of the manifest beside the pin made while the question waits', async () =>
  {
    const world = await setUpPinChange();
    const person = buildSpecPerson('y', () => writeManifest(world, OLDER_PIN, 'renamed'));

    getSpecValue(await runInstall(world, { positionals: [SPEC_PIN], askPerson: person.askPerson }));

    expect(await readProjectFile(world, MANIFEST_FILE_NAME)).toMatchObject({ name: 'renamed', rattle: SPEC_PIN });
  });

  it.each([
    {
      title: 'the pin',
      edit: (world: SpecWorld) => writeManifest(world, UNKNOWN_PIN),
      change: 'rattlebell.json holds another pin',
    },
    {
      title: 'the locked toolchain',
      edit: (world: SpecWorld) => writeLockfile(world, toLockedBuild(OLDER_LOCKED)),
      change: 'rattlebell.lock locks another toolchain',
    },
    {
      title: 'the locked toolchain of a Mac',
      edit: (world: SpecWorld) => writeLockfile(world, OLDER_LOCKED, [GEOMETRY], OLDER_MAC_LOCKED),
      change: 'rattlebell.lock locks another toolchain',
    },
    {
      title: 'the locked packages',
      edit: (world: SpecWorld) => writeLockfile(world, OLDER_LOCKED, ['geometry', 'shapes']),
      change: 'rattlebell.lock locks other packages',
    },
  ])('writes neither file when $title changed while the question waited', async (testCase) =>
  {
    const world = await setUpPinChange();
    const editedTexts: (string | null)[][] = [];
    const person = buildSpecPerson('y', async () =>
    {
      await testCase.edit(world);
      editedTexts.push(await readProjectTexts(world));
    });

    const error = getSpecError(
      await runInstall(world, { positionals: [SPEC_PIN], askPerson: person.askPerson }),
    );

    expect(error).toEqual({
      code: 'confirmation-required',
      message:
        `The project changed while the command ran: ${testCase.change}. The packages the new pin leaves unproved may differ now, so the command wrote neither rattlebell.json nor rattlebell.lock.`,
      fix:
        `Run \`bell toolchain install ${SPEC_PIN}\` again; the toolchain is in the store already, so it downloads nothing.`,
    });
    expect([await readProjectTexts(world)]).toEqual(editedTexts);
  });

  it('names no new pin when another toolchain was locked during the download of the pinned one', async () =>
  {
    const world = await setUpProject({ pin: SPEC_PIN, locked: null });
    const compilers: CompilerStore = {
      ...world.compilers,
      has: async (release) =>
      {
        await writeLockfile(world, OLDER_LOCKED);

        return world.compilers.has(release);
      },
    };

    const error = getSpecError(await runInstall({ ...world, compilers: compilers }));

    expect(error.message).toBe(
      'The project changed while the command ran: rattlebell.lock locks another toolchain. The toolchain to lock may differ now, so the command wrote neither rattlebell.json nor rattlebell.lock.',
    );
    expect(await readProjectFile(world, LOCKFILE_FILE_NAME)).toMatchObject({ toolchain: OLDER_LOCKED });
  });
});

describe('toolchainInstallCommand offline', () =>
{
  it.each([
    {
      title: 'the toolchain alone',
      isProofKitWanted: false,
      text: `does not hold the toolchain of ${SPEC_COMPILER_TEXT}.`,
    },
    {
      title: 'both parts with --proof-kit',
      isProofKitWanted: true,
      text: `does not hold the toolchain of ${SPEC_COMPILER_TEXT} and the proof kit of ${SPEC_COMPILER_TEXT}.`,
    },
  ])('names $title before the question on a change of the pin, and changes nothing', async (testCase) =>
  {
    const world = await setUpProject({ pin: OLDER_PIN, locked: OLDER_LOCKED });
    vi.mocked(listUnprovedLockedVersions).mockReturnValue(GEOMETRY_UNPROVED);
    const before = await readProjectTexts(world);
    const person = buildSpecPerson('y');

    const error = getSpecError(
      await runInstall(world, {
        positionals: [SPEC_PIN],
        isProofKitWanted: testCase.isProofKitWanted,
        askPerson: person.askPerson,
        offline: specOfflineRun,
      }),
    );

    expect(error.code).toBe('not-stored');
    expect(error.message).toContain(testCase.text);
    expect(person.questions).toEqual([]);
    expect(listRequestPaths()).toEqual([LIST_PATH]);
    expect(await readProjectTexts(world)).toEqual(before);
  });

  it('names what a frozen install lacks, and takes it from the store once it is there', async () =>
  {
    const world = await setUpProject({ pin: OLDER_PIN, locked: OLDER_LOCKED });
    const offlineParams = { frozen: true, isProofKitWanted: true, offline: specOfflineRun };

    expect(getSpecError(await runInstall(world, offlineParams)).code).toBe('not-stored');
    expect(listRequestPaths()).toEqual([]);

    getSpecValue(await runInstall(world, { frozen: true, isProofKitWanted: true }));

    expect(getSpecValue(await runInstall(world, offlineParams))).toMatchObject({
      installed: false,
      proofKit: { installed: false },
    });
  });
});

describe('toolchainLsCommand', () =>
{
  const runLocal = async (world: SpecWorld): ReturnType<typeof toolchainLsCommand.run> =>
  {
    return toolchainLsCommand.run({ options: { local: true }, positionals: [] }, buildSpecContext(world));
  };

  it('lists the local builds and proof kits without asking which the registry still lists', async () =>
  {
    const world = await setUpSpecWorld();
    getSpecValue(await runInstall(world, { positionals: [OLDER_PIN], isProofKitWanted: true }));
    serveSpecToolchainList([NEWEST_MAC, NEWEST]);
    getSpecValue(await runInstall(world, { target: MAC_TARGET }));
    fakeRegistry.reset();

    const result = getSpecValue(await runLocal(world));
    const common = { pin: OLDER_PIN, compiler: OLDER.compiler, isPartial: false };
    const build = world.compilers.getFolderPath(toLockedBuild(OLDER_LOCKED));
    const kit = world.compilers.getFolderPath(OLDER_LOCKED);
    const mac = world.compilers.getFolderPath(specLockedMacBuild);

    expect(listRequestPaths()).toEqual([]);
    expect(result).toEqual({
      folders: [
        { pin: SPEC_PIN, compiler: NEWEST_MAC.compiler, part: 'build', isPartial: false, folderPath: mac },
        { ...common, part: 'build', folderPath: build },
        { ...common, part: 'proof-kit', folderPath: kit },
      ],
    });
    const shown = drawSpecResult(toolchainLsCommand, result);

    expect(shown.person).toContain(OLDER_PIN);
    expect(shown.person).toContain(MAC_TARGET);
    expect(shown.person).toContain('proof kit');
    expect(shown.plain).toContain(kit);
    expect(await world.compilers.has(OLDER_LOCKED)).toBe(true);
  });

  it('shows an incomplete download separately and leaves out work folders', async () =>
  {
    const world = await setUpSpecWorld();
    const path = world.compilers.getFolderPath(toLockedBuild(NEWEST_LOCKED));
    const folder = join(dirname(path), `.partial-${basename(path)}`);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'archive'), 'prefix');
    await mkdir(join(dirname(path), '.unpack-build'));

    const result = getSpecValue(await runLocal(world));

    expect(result).toEqual({
      folders: [{ pin: SPEC_PIN, compiler: NEWEST.compiler, part: 'build', isPartial: true, folderPath: folder }],
    });
    expect(drawSpecResult(toolchainLsCommand, result).person).toContain('incomplete');
    expect(await readFile(join(folder, 'archive'), 'utf8')).toBe('prefix');
    expect(listRequestPaths()).toEqual([]);
  });

  it('says when there are no local toolchains without a saved list', async () =>
  {
    const world = await setUpSpecWorld();
    const result = getSpecValue(await runLocal(world));

    expect(result).toEqual({ folders: [] });
    expect(drawSpecResult(toolchainLsCommand, result).plain).toContain('No stored toolchain');
    expect(listRequestPaths()).toEqual([]);
  });

  const runLs = async (world: SpecWorld): Promise<RegistryToolchains> =>
  {
    const result = getSpecValue(
      await toolchainLsCommand.run({ options: { local: false }, positionals: [] }, buildSpecContext(world)),
    );
    assert('toolchains' in result);
    return result;
  };

  it('lists each release a project can pin with what the store holds of it', async () =>
  {
    const world = await setUpProject({ pin: OLDER_PIN });
    await runInstall(world, { isProofKitWanted: true });
    serveSpecToolchainList([specBuiltToolchain, NEWEST, OLDER]);

    const result = await runLs(world);

    expect(result).toEqual({
      toolchains: [
        {
          pin: SPEC_PIN,
          compiler: NEWEST.compiler,
          installed: false,
          proofKit: 'not-installed',
          macToolchain: 'none',
          pinned: false,
        },
        {
          pin: OLDER_PIN,
          compiler: OLDER.compiler,
          installed: true,
          proofKit: 'installed',
          macToolchain: 'none',
          pinned: true,
        },
      ],
    });
    expect(drawSpecResult(toolchainLsCommand, result)).toEqual({
      person: `
  Toolchain                           State           Proof kit
  ${SPEC_PIN}   not installed   not installed
  ${OLDER_PIN}   installed       installed       pinned by this project
`,
      plain: `Toolchain                          State          Proof kit
${SPEC_PIN}  not installed  not installed
${OLDER_PIN}  installed      installed      pinned by this project
`,
    });
  });

  it('says that a release has no proof kit, and nothing of a pin outside a project', async () =>
  {
    const world = await setUpSpecWorld();
    serveSpecToolchainList([removeProofKit(NEWEST)]);

    const result = await runLs(world);

    expect(result.toolchains).toMatchObject([{ proofKit: 'none', pinned: null }]);
    expect(drawSpecResult(toolchainLsCommand, result).plain).toBe(
      `Toolchain                          State          Proof kit
${SPEC_PIN}  not installed  none
`,
    );
  });

  it('says which releases have a toolchain for a Mac once one does, and what the store holds of it', async () =>
  {
    const world = await setUpProject({ pin: SPEC_PIN });
    serveSpecToolchainList([NEWEST_MAC, NEWEST, OLDER]);
    getSpecValue(await runInstall(world, { target: MAC_TARGET }));
    serveSpecToolchainList([NEWEST_MAC, NEWEST, OLDER]);

    const result = await runLs(world);

    expect(result.toolchains).toMatchObject([
      { pin: SPEC_PIN, installed: false, macToolchain: 'installed' },
      { pin: OLDER_PIN, installed: false, macToolchain: 'none' },
    ]);
    expect(drawSpecResult(toolchainLsCommand, result).plain).toBe(
      `Toolchain                          State          Proof kit      For a Mac
${SPEC_PIN}  not installed  not installed  installed  pinned by this project
${OLDER_PIN}  not installed  not installed  none
`,
    );
  });

  it('says that there is none yet', async () =>
  {
    const world = await setUpSpecWorld();
    serveSpecToolchainList([]);

    expect(drawSpecResult(toolchainLsCommand, await runLs(world))).toEqual({
      person: '\n  The registry lists no toolchain that bell can install yet.\n',
      plain: 'The registry lists no toolchain that bell can install yet.\n',
    });
  });

  it.each([
    { title: 'a commit as its pin', fields: { rattle: SPEC_FOUNDATION_COMMIT } },
    { title: 'a mistyped pin', fields: { rattle: 'rattle-foundation' } },
    { title: 'a manifest with an unknown key', fields: { colour: 'red' } },
  ])('lists the releases with none pinned in a project with $title', async (testCase) =>
  {
    const world = await setUpProject({ pin: SPEC_PIN });
    const manifest = buildSpecCrateManifest({ name: 'app', rattle: SPEC_PIN });
    await writeFile(join(world.folderPath, MANIFEST_FILE_NAME), JSON.stringify({ ...manifest, ...testCase.fields }));

    expect((await runLs(world)).toolchains).toMatchObject([
      { pin: SPEC_PIN, pinned: false },
      { pin: OLDER_PIN, pinned: false },
    ]);
  });

  it('lists the releases with the pin of the manifest beside a lockfile from before bell 0.9.0', async () =>
  {
    const world = await setUpProject({ pin: SPEC_PIN });
    await writeFile(join(world.folderPath, LOCKFILE_FILE_NAME), JSON.stringify({ formatVersion: 1, packages: {} }));

    expect((await runLs(world)).toolchains).toMatchObject([
      { pin: SPEC_PIN, pinned: true },
      { pin: OLDER_PIN, pinned: false },
    ]);
  });

  it('lists a version of two commits once, by the commit the project locks, else by the first of the list', async () =>
  {
    const otherCommit: ImportedToolchain = {
      ...removeProofKit(NEWEST),
      compiler: buildSpecFoundationCompiler(SPEC_FOUNDATION_VERSION, 'b'.repeat(40)),
    };
    const world = await setUpProject({ pin: SPEC_PIN, locked: NEWEST_LOCKED });
    await runInstall(world);
    serveSpecToolchainList([otherCommit, NEWEST]);

    expect((await runLs(world)).toolchains).toEqual([
      {
        pin: SPEC_PIN,
        compiler: NEWEST.compiler,
        installed: true,
        proofKit: 'not-installed',
        macToolchain: 'none',
        pinned: true,
      },
    ]);

    await writeLockfile(world, null);

    expect((await runLs(world)).toolchains).toEqual([
      {
        pin: SPEC_PIN,
        compiler: otherCommit.compiler,
        installed: false,
        proofKit: 'none',
        macToolchain: 'none',
        pinned: true,
      },
    ]);
  });
});
