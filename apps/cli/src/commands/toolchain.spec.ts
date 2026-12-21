import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { beforeEach, describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { LockedToolchain, Lockfile } from '@rattlebell/contract/lockfile';
import type { IndexToolchain, RattleRevision, ToolchainIndexDocument } from '@rattlebell/contract/toolchains';
import type { Integrity } from '@rattlebell/contract/versions';

import type { CommandContext, CommandEvent } from '../command.ts';
import type { ProofKitStore, ToolchainStore } from '../lib/toolchain-store.ts';
import type { ProofKitState, StandingProofKit } from '../resolve/proof-kit-state.ts';
import type { ToolchainInstallResult } from './toolchain.ts';

import {
  buildProofKitArchive,
  buildToolchainTarball,
  PROOF_KIT_FIXTURE_ENTRIES,
  TOOLCHAIN_FIXTURE_ENTRIES,
} from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { TOOLCHAIN_COMPILER_PATH } from '@rattlebell/archive/toolchain-rules';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME, manifestSchema } from '@rattlebell/contract/manifest';
import { buildProofKitArchivePath } from '@rattlebell/contract/registry-layout';
import { rattleRevisionSchema } from '@rattlebell/contract/toolchains';

import { saveLockfile } from '../lib/lockfile.ts';
import { saveManifest } from '../lib/project.ts';
import { createPackageStore } from '../lib/store.ts';
import { createProofKitStore, createToolchainStore } from '../lib/toolchain-store.ts';
import { buildSpecCommandContextFromFetch } from '../testing/command-context.ts';
import { createSpecRattleTree } from '../testing/rattle-tree.ts';
import { buildJsonAnswer, fakeRegistry } from '../testing/registry.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { toolchainInstallCommand, toolchainLsCommand } from './toolchain.ts';

const TARGET = 'x86_64-linux';
const NEWEST_RATTLE = rattleRevisionSchema.parse('a'.repeat(40));
const PINNED_RATTLE = rattleRevisionSchema.parse('b'.repeat(40));
const UNKNOWN_RATTLE = rattleRevisionSchema.parse('c'.repeat(40));
const NEWEST_VERIFIED_AT = '2026-03-02T10:00:00.000Z';
const PINNED_VERIFIED_AT = '2026-02-01T10:00:00.000Z';

const ARCHIVE_BYTES = buildToolchainTarball(TOOLCHAIN_FIXTURE_ENTRIES);
const ARCHIVE_INTEGRITY: Integrity = computeIntegrity(ARCHIVE_BYTES);
const NEWEST_LOCKED: LockedToolchain = { rattle: NEWEST_RATTLE, target: TARGET, integrity: ARCHIVE_INTEGRITY };
const OTHER_ARCHIVE_BYTES = buildToolchainTarball([
  ...TOOLCHAIN_FIXTURE_ENTRIES,
  { path: 'NOTICE.old', type: 'File', mode: 0o644, body: 'Other notice' },
]);

const FROZEN_MODES: {
  label: string;
  frozen: boolean | null;
  env: Record<string, string>;
}[] = [
  { label: '--frozen-lockfile', frozen: true, env: {} },
  { label: 'CI=true', frozen: null, env: { CI: 'true' } },
];

const buildIndexToolchain = (params: { rattle: RattleRevision; verifiedAt: string; }): IndexToolchain =>
{
  return {
    rattle: params.rattle,
    target: TARGET,
    integrity: ARCHIVE_INTEGRITY,
    sizeBytes: ARCHIVE_BYTES.length,
    verifiedAt: params.verifiedAt,
    builds: [
      { id: 'build-1', availabilityZone: 'zone-a', cpuModel: 'Test CPU', finishedAt: params.verifiedAt },
      { id: 'build-2', availabilityZone: 'zone-b', cpuModel: 'Test CPU', finishedAt: params.verifiedAt },
    ],
  };
};

const NEWEST_ENTRY = buildIndexToolchain({ rattle: NEWEST_RATTLE, verifiedAt: NEWEST_VERIFIED_AT });
const PINNED_ENTRY = buildIndexToolchain({ rattle: PINNED_RATTLE, verifiedAt: PINNED_VERIFIED_AT });

const KIT_ARCHIVE_BYTES = buildProofKitArchive(PROOF_KIT_FIXTURE_ENTRIES);
const KIT_INTEGRITY: Integrity = computeIntegrity(KIT_ARCHIVE_BYTES);
const OTHER_KIT_INTEGRITY: Integrity = computeIntegrity(Buffer.from('a kit built before'));

const addListedProofKit = (entry: IndexToolchain): IndexToolchain =>
{
  const build = { id: 'kit-build-1', availabilityZone: 'zone-a', cpuModel: 'Test CPU', finishedAt: entry.verifiedAt };

  return { ...entry, proofKit: { integrity: KIT_INTEGRITY, sizeBytes: KIT_ARCHIVE_BYTES.length, build: build } };
};

const NEWEST_ENTRY_WITH_KIT = addListedProofKit(NEWEST_ENTRY);
const PINNED_ENTRY_WITH_KIT = addListedProofKit(PINNED_ENTRY);

const PROOF_KIT_STATE_CASES: {
  state: ProofKitState;
  label: string;
  isKitListed: boolean;
  standingKit: StandingProofKit | null;
}[] = [
  { state: 'none', label: 'no kit', isKitListed: false, standingKit: null },
  { state: 'not-installed', label: 'kit not installed', isKitListed: true, standingKit: null },
  {
    state: 'installed',
    label: 'kit installed',
    isKitListed: true,
    standingKit: { recordedIntegrity: KIT_INTEGRITY, isComplete: true },
  },
  {
    state: 'outdated',
    label: 'kit outdated',
    isKitListed: true,
    standingKit: { recordedIntegrity: OTHER_KIT_INTEGRITY, isComplete: true },
  },
  {
    state: 'incomplete',
    label: 'kit incomplete',
    isKitListed: true,
    standingKit: { recordedIntegrity: KIT_INTEGRITY, isComplete: false },
  },
  {
    state: 'unlisted',
    label: 'kit unlisted',
    isKitListed: false,
    standingKit: { recordedIntegrity: KIT_INTEGRITY, isComplete: true },
  },
];

const buildIndexDocument = (toolchains: IndexToolchain[]): ToolchainIndexDocument =>
{
  return { toolchains: toolchains };
};

const archivePathOf = (rattle: RattleRevision): string =>
{
  return `/registry/toolchains/${TARGET}/${rattle}.tgz`;
};

const kitArchivePathOf = (rattle: RattleRevision): string =>
{
  return buildProofKitArchivePath({ target: TARGET, rattle: rattle, proofKitIntegrity: KIT_INTEGRITY });
};

// The archive bytes by path; a path without them goes to the fake registry, which answers the index.
const servedArchives = new Map<string, Buffer>();
const archiveRequestPaths: string[] = [];
const reportedEvents: CommandEvent[] = [];

const fetchRegistry = (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
{
  if (typeof input !== 'string')
  {
    throw new Error('The registry client passes each URL as a string.');
  }

  const path = new URL(input).pathname;
  const archive = servedArchives.get(path);

  if (archive === undefined)
  {
    return fakeRegistry.fetch(input, init);
  }

  archiveRequestPaths.push(path);

  return Promise.resolve(new Response(archive));
};

const answerIndex = (toolchains: IndexToolchain[]): void =>
{
  fakeRegistry.answerRoute('GET /api/v1/toolchains', [buildJsonAnswer(200, buildIndexDocument(toolchains))]);
};

type SpecWorld = {
  folderPath: string;
  storeRootPath: string;
  toolchains: ToolchainStore;
  proofKitRootPath: string;
  proofKits: ProofKitStore;
};

const setUpSpecWorld = async (): Promise<SpecWorld> =>
{
  const folderPath = await createTemporaryFolder();
  const storeRootPath = await createTemporaryFolder();
  const proofKitRootPath = await createTemporaryFolder();

  return {
    folderPath: folderPath,
    storeRootPath: storeRootPath,
    toolchains: createToolchainStore(storeRootPath),
    proofKitRootPath: proofKitRootPath,
    proofKits: createProofKitStore(proofKitRootPath),
  };
};

const buildSpecContext = (world: SpecWorld, env: Record<string, string>): CommandContext =>
{
  return buildSpecCommandContextFromFetch({
    cwd: world.folderPath,
    env: env,
    fetch: fetchRegistry,
    store: createPackageStore('/nowhere/store'),
    toolchains: world.toolchains,
    proofKits: world.proofKits,
    report: (event) =>
    {
      reportedEvents.push(event);
    },
  });
};

const runInstall = (params: {
  world: SpecWorld;
  positionals?: string[];
  frozen?: boolean | null;
  env?: Record<string, string>;
  isProofKitRequested?: boolean;
}): Promise<BellResult<ToolchainInstallResult>> =>
{
  return toolchainInstallCommand.run(
    {
      options: { 'proof-kit': params.isProofKitRequested ?? false, 'frozen-lockfile': params.frozen ?? null },
      positionals: params.positionals ?? [],
    },
    buildSpecContext(params.world, params.env ?? {}),
  );
};

const writeManifest = async (folderPath: string, rattle: RattleRevision | null): Promise<void> =>
{
  const manifest = manifestSchema.parse({
    name: 'app',
    version: '1.0.0',
    description: 'The application of the spec.',
    license: 'MIT',
    rattle: rattle,
  });

  expect(await saveManifest({ folderPath: folderPath, manifest: manifest })).toEqual({ success: true, value: null });
};

const writeLockfile = async (folderPath: string, lockfile: Lockfile): Promise<void> =>
{
  expect(await saveLockfile({ projectFolderPath: folderPath, lockfile: lockfile })).toEqual({
    success: true,
    value: null,
  });
};

const readTextOrNull = (filePath: string): Promise<string | null> =>
{
  return readFile(filePath, 'utf8').catch(() => null);
};

const readJsonFile = async (filePath: string): Promise<unknown> =>
{
  const text = await readFile(filePath, 'utf8');
  const parsed: unknown = JSON.parse(text);

  return parsed;
};

type ProjectFileTexts = {
  manifest: string | null;
  lockfile: string | null;
};

const readProjectFileTexts = async (folderPath: string): Promise<ProjectFileTexts> =>
{
  return {
    manifest: await readTextOrNull(join(folderPath, MANIFEST_FILE_NAME)),
    lockfile: await readTextOrNull(join(folderPath, LOCKFILE_FILE_NAME)),
  };
};

// The folders of the toolchains in the store, as `<rattle>/<integrity in hex>`.
const listStoredToolchainFolderPaths = async (storeRootPath: string): Promise<string[]> =>
{
  const targetFolderPath = join(storeRootPath, TARGET);
  const rattleNames = await readdir(targetFolderPath).catch(() => []);
  const folderPaths = await Promise.all(rattleNames.map(async (rattleName) =>
  {
    const integrityNames = await readdir(join(targetFolderPath, rattleName));

    return integrityNames.map((integrityName) => join(rattleName, integrityName));
  }));

  return folderPaths.flat();
};

const buildManifestPath = (world: SpecWorld): string => join(world.folderPath, MANIFEST_FILE_NAME);
const buildLockfilePath = (world: SpecWorld): string => join(world.folderPath, LOCKFILE_FILE_NAME);

describe('toolchainInstallCommand', () =>
{
  beforeEach(() =>
  {
    fakeRegistry.reset();
    servedArchives.clear();
    servedArchives.set(archivePathOf(NEWEST_RATTLE), ARCHIVE_BYTES);
    servedArchives.set(archivePathOf(PINNED_RATTLE), ARCHIVE_BYTES);
    archiveRequestPaths.splice(0);
    reportedEvents.splice(0);
    answerIndex([NEWEST_ENTRY, PINNED_ENTRY]);
  });

  it('installs the newest toolchain without an argument and no pin, and writes the pin and the lockfile', async () =>
  {
    const world = await setUpSpecWorld();
    await writeManifest(world.folderPath, null);

    const installed = await runInstall({ world: world });

    expect(installed).toEqual({
      success: true,
      value: {
        toolchain: { rattle: NEWEST_RATTLE, target: TARGET, integrity: ARCHIVE_INTEGRITY },
        installed: true,
        proofKit: null,
      },
    });
    expect(installed.success && toolchainInstallCommand.text(installed.value)).toBe(
      `Installed: the toolchain of Rattle ${NEWEST_RATTLE} for ${TARGET}.`,
    );
    expect(await readJsonFile(buildManifestPath(world))).toMatchObject({ rattle: NEWEST_RATTLE });
    expect(await readJsonFile(buildLockfilePath(world))).toMatchObject({
      toolchain: { rattle: NEWEST_RATTLE, target: TARGET, integrity: ARCHIVE_INTEGRITY },
    });
    expect(await world.toolchains.has(NEWEST_LOCKED)).toBe(true);
  });

  it('reports the download as an activity before it fetches the archive', async () =>
  {
    const world = await setUpSpecWorld();
    await writeManifest(world.folderPath, null);

    await runInstall({ world: world });

    expect(reportedEvents).toEqual([{ kind: 'activity', label: 'Downloading the toolchain', progress: null }]);
  });

  it('installs the pinned commit without an argument', async () =>
  {
    const world = await setUpSpecWorld();
    await writeManifest(world.folderPath, PINNED_RATTLE);

    const installed = await runInstall({ world: world });

    expect(installed).toEqual({
      success: true,
      value: {
        toolchain: { rattle: PINNED_RATTLE, target: TARGET, integrity: ARCHIVE_INTEGRITY },
        installed: true,
        proofKit: null,
      },
    });
    expect(await readJsonFile(buildManifestPath(world))).toMatchObject({ rattle: PINNED_RATTLE });
    expect(await readJsonFile(buildLockfilePath(world))).toMatchObject({ toolchain: { rattle: PINNED_RATTLE } });
  });

  it('installs the commit given instead of the pin and rewrites the pin to it', async () =>
  {
    const world = await setUpSpecWorld();
    await writeManifest(world.folderPath, PINNED_RATTLE);

    const installed = await runInstall({ world: world, positionals: [NEWEST_RATTLE] });

    expect(installed).toEqual({
      success: true,
      value: {
        toolchain: { rattle: NEWEST_RATTLE, target: TARGET, integrity: ARCHIVE_INTEGRITY },
        installed: true,
        proofKit: null,
      },
    });
    expect(await readJsonFile(buildManifestPath(world))).toMatchObject({ rattle: NEWEST_RATTLE });
    expect(await readJsonFile(buildLockfilePath(world))).toMatchObject({ toolchain: { rattle: NEWEST_RATTLE } });
  });

  it('answers installed false for a toolchain the store holds, and fetches no archive', async () =>
  {
    const world = await setUpSpecWorld();
    await writeManifest(world.folderPath, null);
    await world.toolchains.add({
      key: { target: TARGET, rattle: NEWEST_RATTLE, integrity: ARCHIVE_INTEGRITY },
      archive: Readable.from([ARCHIVE_BYTES]),
      expectedIntegrity: ARCHIVE_INTEGRITY,
      expectedSizeBytes: null,
    });

    const installed = await runInstall({ world: world });

    expect(installed).toEqual({
      success: true,
      value: {
        toolchain: { rattle: NEWEST_RATTLE, target: TARGET, integrity: ARCHIVE_INTEGRITY },
        installed: false,
        proofKit: null,
      },
    });
    expect(installed.success && toolchainInstallCommand.text(installed.value)).toBe(
      `Found in the store: the toolchain of Rattle ${NEWEST_RATTLE} for ${TARGET}.`,
    );
    expect(archiveRequestPaths).toEqual([]);
    expect(reportedEvents).toEqual([]);
  });

  it('answers invalid-request for an argument that is not a commit, without reading the index', async () =>
  {
    const world = await setUpSpecWorld();

    const installed = await runInstall({ world: world, positionals: ['not-a-commit'] });

    expect(installed).toMatchObject({ success: false, error: { code: 'invalid-request' } });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('answers toolchain-not-found with an empty index, and names RATTLE_HOME as the fix', async () =>
  {
    const world = await setUpSpecWorld();
    await writeManifest(world.folderPath, null);
    answerIndex([]);
    const before = await readProjectFileTexts(world.folderPath);

    const installed = await runInstall({ world: world });

    expect(installed).toEqual({
      success: false,
      error: {
        code: 'toolchain-not-found',
        message: 'The registry has not verified a toolchain of Rattle yet.',
        fix:
          'Run the command again once the registry lists a toolchain in bell toolchain ls. RATTLE_HOME still works: set it to the folder rattle of a checkout of the Rattle repository in which the compiler was built.',
      },
    });
    expect(await readProjectFileTexts(world.folderPath)).toEqual(before);
  });

  it('answers toolchain-not-found for an unlisted commit, and names the newest commit as the fix', async () =>
  {
    const world = await setUpSpecWorld();
    await writeManifest(world.folderPath, null);

    const installed = await runInstall({ world: world, positionals: [UNKNOWN_RATTLE] });

    expect(installed).toEqual({
      success: false,
      error: {
        code: 'toolchain-not-found',
        message: `The registry has verified no toolchain of Rattle ${UNKNOWN_RATTLE} for ${TARGET}.`,
        fix:
          `Install the newest verified toolchain with \`bell toolchain install ${NEWEST_RATTLE}\`, or pick another from bell toolchain ls.`,
      },
    });
  });

  it('answers integrity-mismatch for a lockfile that locks another integrity, and changes no file', async () =>
  {
    const world = await setUpSpecWorld();
    await writeManifest(world.folderPath, null);
    await writeLockfile(world.folderPath, {
      formatVersion: 1,
      packages: {},
      toolchain: { rattle: NEWEST_RATTLE, target: TARGET, integrity: computeIntegrity(Buffer.from('other')) },
    });
    const before = await readProjectFileTexts(world.folderPath);

    const installed = await runInstall({ world: world });

    expect(installed).toMatchObject({ success: false, error: { code: 'integrity-mismatch' } });
    expect(await readProjectFileTexts(world.folderPath)).toEqual(before);
    expect(await world.toolchains.has(NEWEST_LOCKED)).toBe(false);
    expect(archiveRequestPaths).toEqual([]);
  });

  it('answers integrity-mismatch for an archive that does not match the index, and leaves no folder', async () =>
  {
    const world = await setUpSpecWorld();
    await writeManifest(world.folderPath, null);
    servedArchives.set(archivePathOf(NEWEST_RATTLE), OTHER_ARCHIVE_BYTES);
    const before = await readProjectFileTexts(world.folderPath);

    const installed = await runInstall({ world: world });

    expect(installed).toMatchObject({ success: false, error: { code: 'integrity-mismatch' } });
    expect(await world.toolchains.has(NEWEST_LOCKED)).toBe(false);
    expect(await listStoredToolchainFolderPaths(world.storeRootPath)).toEqual([]);
    expect(await readProjectFileTexts(world.folderPath)).toEqual(before);
  });

  it.each(FROZEN_MODES)('installs what the lockfile locks with $label and changes neither file', async (testCase) =>
  {
    const world = await setUpSpecWorld();
    const locked: LockedToolchain = { rattle: PINNED_RATTLE, target: TARGET, integrity: ARCHIVE_INTEGRITY };
    await writeManifest(world.folderPath, PINNED_RATTLE);
    await writeLockfile(world.folderPath, { formatVersion: 1, packages: {}, toolchain: locked });
    const before = await readProjectFileTexts(world.folderPath);

    const installed = await runInstall({ world: world, frozen: testCase.frozen, env: testCase.env });

    expect(installed).toEqual({ success: true, value: { toolchain: locked, installed: true, proofKit: null } });
    expect(await readProjectFileTexts(world.folderPath)).toEqual(before);
    expect(fakeRegistry.requests).toEqual([]);
    expect(archiveRequestPaths).toEqual([archivePathOf(PINNED_RATTLE)]);
  });

  it('installs the locked integrity on a frozen install while the store holds the locked commit under another', async () =>
  {
    const world = await setUpSpecWorld();
    const locked: LockedToolchain = { rattle: PINNED_RATTLE, target: TARGET, integrity: ARCHIVE_INTEGRITY };
    await writeManifest(world.folderPath, PINNED_RATTLE);
    await writeLockfile(world.folderPath, { formatVersion: 1, packages: {}, toolchain: locked });
    await world.toolchains.add({
      key: { rattle: PINNED_RATTLE, target: TARGET, integrity: computeIntegrity(OTHER_ARCHIVE_BYTES) },
      archive: Readable.from([OTHER_ARCHIVE_BYTES]),
      expectedIntegrity: computeIntegrity(OTHER_ARCHIVE_BYTES),
      expectedSizeBytes: null,
    });

    const installed = await runInstall({ world: world, frozen: true });

    expect(installed).toEqual({ success: true, value: { toolchain: locked, installed: true, proofKit: null } });
    expect(archiveRequestPaths).toEqual([archivePathOf(PINNED_RATTLE)]);
    expect(await world.toolchains.has(locked)).toBe(true);
  });

  it.each(FROZEN_MODES)('answers lockfile-frozen with $label when no toolchain is locked', async (testCase) =>
  {
    const world = await setUpSpecWorld();
    await writeManifest(world.folderPath, null);
    await writeLockfile(world.folderPath, { formatVersion: 1, packages: {} });
    const before = await readProjectFileTexts(world.folderPath);

    const installed = await runInstall({ world: world, frozen: testCase.frozen, env: testCase.env });

    expect(installed).toMatchObject({
      success: false,
      error: {
        code: 'lockfile-frozen',
        message: `${LOCKFILE_FILE_NAME} locks no toolchain, and a frozen install never writes one.`,
      },
    });
    expect(await readProjectFileTexts(world.folderPath)).toEqual(before);
    expect(await listStoredToolchainFolderPaths(world.storeRootPath)).toEqual([]);
  });

  it.each(FROZEN_MODES)('answers lockfile-frozen with $label when the pin is not locked', async (testCase) =>
  {
    const world = await setUpSpecWorld();
    await writeManifest(world.folderPath, PINNED_RATTLE);
    await writeLockfile(world.folderPath, {
      formatVersion: 1,
      packages: {},
      toolchain: { rattle: NEWEST_RATTLE, target: TARGET, integrity: ARCHIVE_INTEGRITY },
    });
    const before = await readProjectFileTexts(world.folderPath);

    const installed = await runInstall({ world: world, frozen: testCase.frozen, env: testCase.env });

    expect(installed).toMatchObject({
      success: false,
      error: {
        code: 'lockfile-frozen',
        message: `rattlebell.json pins Rattle ${PINNED_RATTLE}, but rattlebell.lock locks ${NEWEST_RATTLE}.`,
      },
    });
    expect(await readProjectFileTexts(world.folderPath)).toEqual(before);
  });

  it('writes the files with --no-frozen-lockfile when CI is set', async () =>
  {
    const world = await setUpSpecWorld();
    await writeManifest(world.folderPath, null);

    const installed = await runInstall({ world: world, frozen: false, env: { CI: 'true' } });

    expect(installed).toMatchObject({ success: true, value: { installed: true } });
    expect(await readJsonFile(buildLockfilePath(world))).toMatchObject({
      toolchain: { rattle: NEWEST_RATTLE, target: TARGET, integrity: ARCHIVE_INTEGRITY },
    });
  });

  it('installs outside a project into the store and writes no file', async () =>
  {
    const world = await setUpSpecWorld();

    const installed = await runInstall({ world: world });

    expect(installed).toEqual({
      success: true,
      value: {
        toolchain: { rattle: NEWEST_RATTLE, target: TARGET, integrity: ARCHIVE_INTEGRITY },
        installed: true,
        proofKit: null,
      },
    });
    expect(await world.toolchains.has(NEWEST_LOCKED)).toBe(true);
    expect(await readdir(world.folderPath)).toEqual([]);
  });
});

// Through the real stores, so these wait for the spooled unpack and the integrity record of the proof kit store.
describe('toolchainInstallCommand --proof-kit', () =>
{
  beforeEach(() =>
  {
    fakeRegistry.reset();
    servedArchives.clear();
    servedArchives.set(archivePathOf(NEWEST_RATTLE), ARCHIVE_BYTES);
    servedArchives.set(archivePathOf(PINNED_RATTLE), ARCHIVE_BYTES);
    servedArchives.set(kitArchivePathOf(NEWEST_RATTLE), KIT_ARCHIVE_BYTES);
    servedArchives.set(kitArchivePathOf(PINNED_RATTLE), KIT_ARCHIVE_BYTES);
    archiveRequestPaths.splice(0);
    reportedEvents.splice(0);
    answerIndex([NEWEST_ENTRY_WITH_KIT, PINNED_ENTRY_WITH_KIT]);
  });

  it('installs the toolchain and its proof kit with the compiler and the record, then writes the files', async () =>
  {
    const world = await setUpSpecWorld();
    await writeManifest(world.folderPath, null);

    const installed = await runInstall({ world: world, isProofKitRequested: true });

    expect(installed).toEqual({
      success: true,
      value: { toolchain: NEWEST_LOCKED, installed: true, proofKit: { integrity: KIT_INTEGRITY, installed: true } },
    });
    expect(installed.success && toolchainInstallCommand.text(installed.value)).toBe(
      `Installed: the toolchain of Rattle ${NEWEST_RATTLE} for ${TARGET}, and its proof kit.`,
    );
    expect(reportedEvents).toEqual([
      { kind: 'activity', label: 'Downloading the toolchain', progress: null },
      {
        kind: 'activity',
        label: `Downloading and unpacking the proof kit of Rattle ${NEWEST_RATTLE}, ${KIT_ARCHIVE_BYTES.length} bytes`,
        progress: null,
      },
    ]);

    const kitCompilerPath = join(world.proofKits.getFolderPath(NEWEST_LOCKED), TOOLCHAIN_COMPILER_PATH);
    const toolchainCompilerPath = join(world.toolchains.getFolderPath(NEWEST_LOCKED), TOOLCHAIN_COMPILER_PATH);

    expect((await stat(kitCompilerPath)).mode & 0o777).toBe(0o555);
    expect(await readFile(kitCompilerPath, 'utf8')).toBe(await readFile(toolchainCompilerPath, 'utf8'));
    expect(await world.proofKits.loadIntegrity(NEWEST_LOCKED)).toBe(KIT_INTEGRITY);
    expect(await readJsonFile(buildLockfilePath(world))).toMatchObject({ toolchain: NEWEST_LOCKED });
  });

  it('finds the toolchain and its proof kit in the store on a second run, and fetches no archive', async () =>
  {
    const world = await setUpSpecWorld();
    await writeManifest(world.folderPath, null);
    await runInstall({ world: world, isProofKitRequested: true });
    archiveRequestPaths.splice(0);
    answerIndex([NEWEST_ENTRY_WITH_KIT, PINNED_ENTRY_WITH_KIT]);

    const installed = await runInstall({ world: world, isProofKitRequested: true });

    expect(installed).toEqual({
      success: true,
      value: { toolchain: NEWEST_LOCKED, installed: false, proofKit: { integrity: KIT_INTEGRITY, installed: false } },
    });
    expect(installed.success && toolchainInstallCommand.text(installed.value)).toBe(
      `Found in the store: the toolchain of Rattle ${NEWEST_RATTLE} for ${TARGET}, and its proof kit.`,
    );
    expect(archiveRequestPaths).toEqual([]);
  });

  it('answers proof-kit-not-found for a toolchain listed without a kit, and changes nothing', async () =>
  {
    const world = await setUpSpecWorld();
    await writeManifest(world.folderPath, null);
    answerIndex([NEWEST_ENTRY, PINNED_ENTRY]);
    const before = await readProjectFileTexts(world.folderPath);

    const installed = await runInstall({ world: world, isProofKitRequested: true });

    expect(installed).toMatchObject({ success: false, error: { code: 'proof-kit-not-found' } });
    expect(await readProjectFileTexts(world.folderPath)).toEqual(before);
    expect(await world.toolchains.has(NEWEST_LOCKED)).toBe(false);
    expect(archiveRequestPaths).toEqual([]);
  });

  it.each(FROZEN_MODES)('installs the locked toolchain and its kit with $label and writes no file', async (testCase) =>
  {
    const world = await setUpSpecWorld();
    const locked: LockedToolchain = { rattle: PINNED_RATTLE, target: TARGET, integrity: ARCHIVE_INTEGRITY };
    await writeManifest(world.folderPath, PINNED_RATTLE);
    await writeLockfile(world.folderPath, { formatVersion: 1, packages: {}, toolchain: locked });
    const before = await readProjectFileTexts(world.folderPath);

    const installed = await runInstall({
      world: world,
      frozen: testCase.frozen,
      env: testCase.env,
      isProofKitRequested: true,
    });

    expect(installed).toEqual({
      success: true,
      value: { toolchain: locked, installed: true, proofKit: { integrity: KIT_INTEGRITY, installed: true } },
    });
    expect(await readProjectFileTexts(world.folderPath)).toEqual(before);
    expect(archiveRequestPaths).toEqual([archivePathOf(PINNED_RATTLE), kitArchivePathOf(PINNED_RATTLE)]);
    expect(await world.proofKits.has(locked)).toBe(true);
  });

  it('answers integrity-mismatch on a frozen install when the index lists another build of the locked toolchain', async () =>
  {
    const world = await setUpSpecWorld();
    const locked: LockedToolchain = {
      rattle: PINNED_RATTLE,
      target: TARGET,
      integrity: computeIntegrity(OTHER_ARCHIVE_BYTES),
    };
    await writeManifest(world.folderPath, PINNED_RATTLE);
    await writeLockfile(world.folderPath, { formatVersion: 1, packages: {}, toolchain: locked });
    const before = await readProjectFileTexts(world.folderPath);

    const installed = await runInstall({ world: world, frozen: true, isProofKitRequested: true });

    expect(installed).toMatchObject({ success: false, error: { code: 'integrity-mismatch' } });
    expect(await readProjectFileTexts(world.folderPath)).toEqual(before);
    expect(await listStoredToolchainFolderPaths(world.storeRootPath)).toEqual([]);
    expect(archiveRequestPaths).toEqual([]);
  });
});

describe('toolchainLsCommand', () =>
{
  beforeEach(() =>
  {
    fakeRegistry.reset();
    answerIndex([NEWEST_ENTRY, PINNED_ENTRY]);
  });

  it('lists the verified toolchains in a project with the installed and the pinned state', async () =>
  {
    const world = await setUpSpecWorld();
    await writeManifest(world.folderPath, PINNED_RATTLE);
    await world.toolchains.add({
      key: { target: TARGET, rattle: NEWEST_RATTLE, integrity: ARCHIVE_INTEGRITY },
      archive: Readable.from([ARCHIVE_BYTES]),
      expectedIntegrity: ARCHIVE_INTEGRITY,
      expectedSizeBytes: null,
    });

    const listed = await toolchainLsCommand.run(
      { options: {}, positionals: [] },
      buildSpecContext(world, {}),
    );

    expect(listed).toEqual({
      success: true,
      value: {
        toolchains: [
          { rattle: NEWEST_RATTLE, verifiedAt: NEWEST_VERIFIED_AT, installed: true, proofKit: 'none', pinned: false },
          { rattle: PINNED_RATTLE, verifiedAt: PINNED_VERIFIED_AT, installed: false, proofKit: 'none', pinned: true },
        ],
      },
    });
    expect(listed.success && toolchainLsCommand.text(listed.value)).toBe(
      `${NEWEST_RATTLE}  2026-03-02  installed  no kit\n${PINNED_RATTLE}  2026-02-01  not installed  no kit  pinned`,
    );
  });

  it('lists the verified toolchains outside a project without a pinned state', async () =>
  {
    const world = await setUpSpecWorld();

    const listed = await toolchainLsCommand.run(
      { options: {}, positionals: [] },
      buildSpecContext(world, {}),
    );

    expect(listed).toEqual({
      success: true,
      value: {
        toolchains: [
          { rattle: NEWEST_RATTLE, verifiedAt: NEWEST_VERIFIED_AT, installed: false, proofKit: 'none', pinned: null },
          { rattle: PINNED_RATTLE, verifiedAt: PINNED_VERIFIED_AT, installed: false, proofKit: 'none', pinned: null },
        ],
      },
    });
    expect(listed.success && toolchainLsCommand.text(listed.value)).toBe(
      `${NEWEST_RATTLE}  2026-03-02  not installed  no kit\n${PINNED_RATTLE}  2026-02-01  not installed  no kit`,
    );
  });

  it.each(PROOF_KIT_STATE_CASES)('shows the proof kit state $state as "$label"', async (testCase) =>
  {
    const world = await setUpSpecWorld();
    answerIndex([testCase.isKitListed ? NEWEST_ENTRY_WITH_KIT : NEWEST_ENTRY]);
    const records = new Map<string, Integrity | null>();
    const proofKitFolders = createProofKitStore(world.proofKitRootPath);
    const proofKits: ProofKitStore = {
      ...proofKitFolders,
      loadIntegrity: (key) => Promise.resolve(records.get(proofKitFolders.getFolderPath(key)) ?? null),
    };
    const kitFolderPath = proofKits.getFolderPath(NEWEST_LOCKED);

    if (testCase.standingKit !== null)
    {
      await createSpecRattleTree(kitFolderPath);
      records.set(kitFolderPath, testCase.standingKit.recordedIntegrity);
    }

    if (testCase.standingKit !== null && !testCase.standingKit.isComplete)
    {
      await rm(join(kitFolderPath, 'build', 'checked'), { recursive: true });
    }

    const listed = await toolchainLsCommand.run(
      { options: {}, positionals: [] },
      buildSpecContext({ ...world, proofKits: proofKits }, {}),
    );

    expect(listed).toEqual({
      success: true,
      value: {
        toolchains: [
          {
            rattle: NEWEST_RATTLE,
            verifiedAt: NEWEST_VERIFIED_AT,
            installed: false,
            proofKit: testCase.state,
            pinned: null,
          },
        ],
      },
    });
    expect(listed.success && toolchainLsCommand.text(listed.value)).toBe(
      `${NEWEST_RATTLE}  2026-03-02  not installed  ${testCase.label}`,
    );
  });

  it('answers the one line that the registry has not verified a toolchain yet for an empty index', async () =>
  {
    const world = await setUpSpecWorld();
    answerIndex([]);

    const listed = await toolchainLsCommand.run(
      { options: {}, positionals: [] },
      buildSpecContext(world, {}),
    );

    expect(listed).toEqual({ success: true, value: { toolchains: [] } });
    expect(listed.success && toolchainLsCommand.text(listed.value)).toBe(
      'The registry has not verified a toolchain of Rattle yet.',
    );
  });
});
