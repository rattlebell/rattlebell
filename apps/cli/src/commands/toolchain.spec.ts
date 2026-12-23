import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { beforeEach, describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { LockedToolchain, Lockfile } from '@rattlebell/contract/lockfile';
import type { IndexToolchain, RattleRevision, ToolchainIndexDocument } from '@rattlebell/contract/toolchains';
import type { Integrity } from '@rattlebell/contract/versions';

import type { AskPerson, CommandContext, CommandEvent } from '../command.ts';
import type { ProofKitStore, ToolchainStore } from '../lib/toolchain-store.ts';
import type { ProofKitState } from '../resolve/proof-kit-state.ts';
import type { ToolchainInstallResult } from './toolchain.ts';

import {
  buildProofKitArchive,
  buildToolchainTarball,
  PROOF_KIT_FIXTURE_ENTRIES,
  TOOLCHAIN_FIXTURE_ENTRIES,
} from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { TOOLCHAIN_COMPILER_PATH } from '@rattlebell/archive/toolchain-rules';
import { buildJsonAnswer, fakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { buildProofKitArchivePath } from '@rattlebell/contract/registry-layout';
import { rattleRevisionSchema } from '@rattlebell/contract/toolchains';

import { saveLockfile } from '../lib/lockfile.ts';
import { saveManifest } from '../lib/project.ts';
import { createPackageStore } from '../lib/store.ts';
import { createProofKitStore, createToolchainStore } from '../lib/toolchain-store.ts';
import { buildSpecCommandContextFromFetch } from '../testing/command-context.ts';
import {
  buildLockedRegistryPackage,
  buildSpecIndexDocument,
  buildSpecLockfile,
  buildSpecManifest,
} from '../testing/dependency-commands.ts';
import { buildSpecAcceptedCheck } from '../testing/index-versions.ts';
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

const emptyPinChangeReport = { unproved: [], unchecked: [] };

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
}[] = [
  { state: 'none', label: 'no kit' },
  { state: 'not-installed', label: 'kit not installed' },
  { state: 'installed', label: 'kit installed' },
  { state: 'outdated', label: 'kit outdated' },
  { state: 'incomplete', label: 'kit incomplete' },
  { state: 'unlisted', label: 'kit unlisted' },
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

// Forgets every request, archive, and event, then lists the toolchains and serves the archives of both.
const resetSpecRegistry = (toolchains: IndexToolchain[]): void =>
{
  fakeRegistry.reset();
  servedArchives.clear();
  servedArchives.set(archivePathOf(NEWEST_RATTLE), ARCHIVE_BYTES);
  servedArchives.set(archivePathOf(PINNED_RATTLE), ARCHIVE_BYTES);
  servedArchives.set(kitArchivePathOf(NEWEST_RATTLE), KIT_ARCHIVE_BYTES);
  servedArchives.set(kitArchivePathOf(PINNED_RATTLE), KIT_ARCHIVE_BYTES);
  archiveRequestPaths.splice(0);
  reportedEvents.splice(0);
  answerIndex(toolchains);
};

type SpecWorld = {
  folderPath: string;
  storeRootPath: string;
  toolchains: ToolchainStore;
  proofKits: ProofKitStore;
};

const setUpSpecWorld = async (): Promise<SpecWorld> =>
{
  const folderPath = await createTemporaryFolder();
  const storeRootPath = await createTemporaryFolder();

  return {
    folderPath: folderPath,
    storeRootPath: storeRootPath,
    toolchains: createToolchainStore(storeRootPath),
    proofKits: createProofKitStore(await createTemporaryFolder()),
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
  askPerson?: AskPerson;
}): Promise<BellResult<ToolchainInstallResult>> =>
{
  const context = buildSpecContext(params.world, params.env ?? {});

  return toolchainInstallCommand.run(
    {
      options: { 'proof-kit': params.isProofKitRequested ?? false, 'frozen-lockfile': params.frozen ?? null },
      positionals: params.positionals ?? [],
    },
    { ...context, askPerson: params.askPerson ?? null },
  );
};

const writeManifest = async (params: {
  folderPath: string;
  rattle: RattleRevision | null;
  unsafeDependencies?: Record<string, string>;
}): Promise<void> =>
{
  const manifest = {
    ...buildSpecManifest({}, { unsafeDependencies: params.unsafeDependencies ?? {} }),
    rattle: params.rattle,
  };

  expect(await saveManifest({ folderPath: params.folderPath, manifest: manifest })).toEqual({
    success: true,
    value: null,
  });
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
    resetSpecRegistry([NEWEST_ENTRY, PINNED_ENTRY]);
  });

  it('installs the newest toolchain without an argument and no pin, and writes the pin and the lockfile', async () =>
  {
    const world = await setUpSpecWorld();
    await writeManifest({ folderPath: world.folderPath, rattle: null });

    const installed = await runInstall({ world: world });

    expect(installed).toEqual({
      success: true,
      value: {
        toolchain: { rattle: NEWEST_RATTLE, target: TARGET, integrity: ARCHIVE_INTEGRITY },
        installed: true,
        proofKit: null,
        ...emptyPinChangeReport,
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
    await writeManifest({ folderPath: world.folderPath, rattle: null });

    await runInstall({ world: world });

    expect(reportedEvents).toEqual([{ kind: 'activity', label: 'Downloading the toolchain', progress: null }]);
  });

  it('installs the pinned commit without an argument', async () =>
  {
    const world = await setUpSpecWorld();
    await writeManifest({ folderPath: world.folderPath, rattle: PINNED_RATTLE });

    const installed = await runInstall({ world: world });

    expect(installed).toEqual({
      success: true,
      value: {
        toolchain: { rattle: PINNED_RATTLE, target: TARGET, integrity: ARCHIVE_INTEGRITY },
        installed: true,
        proofKit: null,
        ...emptyPinChangeReport,
      },
    });
    expect(await readJsonFile(buildManifestPath(world))).toMatchObject({ rattle: PINNED_RATTLE });
    expect(await readJsonFile(buildLockfilePath(world))).toMatchObject({ toolchain: { rattle: PINNED_RATTLE } });
  });

  it('installs the commit given instead of the pin and rewrites the pin to it', async () =>
  {
    const world = await setUpSpecWorld();
    await writeManifest({ folderPath: world.folderPath, rattle: PINNED_RATTLE });

    const installed = await runInstall({ world: world, positionals: [NEWEST_RATTLE] });

    expect(installed).toEqual({
      success: true,
      value: {
        toolchain: { rattle: NEWEST_RATTLE, target: TARGET, integrity: ARCHIVE_INTEGRITY },
        installed: true,
        proofKit: null,
        ...emptyPinChangeReport,
      },
    });
    expect(await readJsonFile(buildManifestPath(world))).toMatchObject({ rattle: NEWEST_RATTLE });
    expect(await readJsonFile(buildLockfilePath(world))).toMatchObject({ toolchain: { rattle: NEWEST_RATTLE } });
  });

  it('answers installed false for a toolchain the store holds, and fetches no archive', async () =>
  {
    const world = await setUpSpecWorld();
    await writeManifest({ folderPath: world.folderPath, rattle: null });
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
        ...emptyPinChangeReport,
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
    await writeManifest({ folderPath: world.folderPath, rattle: null });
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
    await writeManifest({ folderPath: world.folderPath, rattle: null });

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
    await writeManifest({ folderPath: world.folderPath, rattle: null });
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
    await writeManifest({ folderPath: world.folderPath, rattle: null });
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
    await writeManifest({ folderPath: world.folderPath, rattle: PINNED_RATTLE });
    await writeLockfile(world.folderPath, { formatVersion: 1, packages: {}, toolchain: locked });
    const before = await readProjectFileTexts(world.folderPath);

    const installed = await runInstall({ world: world, frozen: testCase.frozen, env: testCase.env });

    expect(installed).toEqual({
      success: true,
      value: { toolchain: locked, installed: true, proofKit: null, ...emptyPinChangeReport },
    });
    expect(await readProjectFileTexts(world.folderPath)).toEqual(before);
    expect(fakeRegistry.requests).toEqual([]);
    expect(archiveRequestPaths).toEqual([archivePathOf(PINNED_RATTLE)]);
  });

  it('installs the locked integrity on a frozen install while the store holds the locked commit under another', async () =>
  {
    const world = await setUpSpecWorld();
    const locked: LockedToolchain = { rattle: PINNED_RATTLE, target: TARGET, integrity: ARCHIVE_INTEGRITY };
    await writeManifest({ folderPath: world.folderPath, rattle: PINNED_RATTLE });
    await writeLockfile(world.folderPath, { formatVersion: 1, packages: {}, toolchain: locked });
    await world.toolchains.add({
      key: { rattle: PINNED_RATTLE, target: TARGET, integrity: computeIntegrity(OTHER_ARCHIVE_BYTES) },
      archive: Readable.from([OTHER_ARCHIVE_BYTES]),
      expectedIntegrity: computeIntegrity(OTHER_ARCHIVE_BYTES),
      expectedSizeBytes: null,
    });

    const installed = await runInstall({ world: world, frozen: true });

    expect(installed).toEqual({
      success: true,
      value: { toolchain: locked, installed: true, proofKit: null, ...emptyPinChangeReport },
    });
    expect(archiveRequestPaths).toEqual([archivePathOf(PINNED_RATTLE)]);
    expect(await world.toolchains.has(locked)).toBe(true);
  });

  it.each(FROZEN_MODES)('answers lockfile-frozen with $label when no toolchain is locked', async (testCase) =>
  {
    const world = await setUpSpecWorld();
    await writeManifest({ folderPath: world.folderPath, rattle: null });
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
    await writeManifest({ folderPath: world.folderPath, rattle: PINNED_RATTLE });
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
    await writeManifest({ folderPath: world.folderPath, rattle: null });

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
        ...emptyPinChangeReport,
      },
    });
    expect(await world.toolchains.has(NEWEST_LOCKED)).toBe(true);
    expect(await readdir(world.folderPath)).toEqual([]);
  });
});

const LOCKED_VERSION = '1.5.0';

const answerPackageIndex = (name: string, provedWith: RattleRevision[]): void =>
{
  const document = buildSpecIndexDocument(name, [LOCKED_VERSION], {
    platforms: { [LOCKED_VERSION]: provedWith.map((rattle) => buildSpecAcceptedCheck([{}], rattle)) },
  });

  fakeRegistry.answerRoute(`GET /api/v1/packages/${name}/index`, [buildJsonAnswer(200, document)]);
};

const buildLockfileOf = (names: string[]): Lockfile =>
{
  return buildSpecLockfile(
    Object.fromEntries(names.map((name) => [name, buildLockedRegistryPackage(name, LOCKED_VERSION)])),
  );
};

const setUpLockedWorld = async (params: {
  pin: RattleRevision | null;
  lockedNames: string[];
  unsafeDependencies?: Record<string, string>;
}): Promise<SpecWorld> =>
{
  const world = await setUpSpecWorld();
  await writeManifest({
    folderPath: world.folderPath,
    rattle: params.pin,
    unsafeDependencies: params.unsafeDependencies ?? {},
  });
  await writeLockfile(world.folderPath, buildLockfileOf(params.lockedNames));

  return world;
};

type SpecPerson = {
  askPerson: AskPerson;
  questions: string[];
};

// The edit happens while the question waits for its answer.
const buildSpecPerson = (answer: string, editProject: () => Promise<void> = () => Promise.resolve()): SpecPerson =>
{
  const questions: string[] = [];

  return {
    askPerson: async (question) =>
    {
      questions.push(question);
      await editProject();

      return answer;
    },
    questions: questions,
  };
};

const listPackageRequestPaths = (): string[] =>
{
  return fakeRegistry.requests.map((request) => request.path).filter((path) => path.includes('/packages/'));
};

const buildPinChangeNotice = (packageLine: string): CommandEvent =>
{
  return {
    kind: 'notice',
    text: `rattlebell.lock locks packages that are not known to be proved with Rattle ${NEWEST_RATTLE}:
  ${packageLine}
The next \`bell install\` moves them to versions proved with that Rattle and fails where there is none. It leaves those of failedProofDependencies and unsafeDependencies as they are, but fails on one of unsafeDependencies that Rattle refused, unless its range holds another version.`,
  };
};

const fooUnproved = {
  name: 'foo',
  version: '1.5.0',
  reason: {
    kind: 'not-accepted',
    state: 'accepted-elsewhere',
    acceptedRattle: PINNED_RATTLE,
    judgedRattle: NEWEST_RATTLE,
  },
};
const fooNotice = buildPinChangeNotice('foo 1.5.0 (proved with Rattle bbbbbbb, not with Rattle aaaaaaa)');
const fooUnknownNotice = buildPinChangeNotice('foo (unknown, because its index document did not load)');
const downloadEvent: CommandEvent = { kind: 'activity', label: 'Downloading the toolchain', progress: null };

describe('toolchainInstallCommand on a change of the pin', () =>
{
  beforeEach(() =>
  {
    resetSpecRegistry([NEWEST_ENTRY, PINNED_ENTRY]);
    answerPackageIndex('foo', [PINNED_RATTLE]);
    answerPackageIndex('bar', [NEWEST_RATTLE, PINNED_RATTLE]);
  });

  it.each(['y', 'yes', ' YES '])('lists the unproved packages and goes on with the answer "%s"', async (answer) =>
  {
    const world = await setUpLockedWorld({ pin: PINNED_RATTLE, lockedNames: ['foo', 'bar'] });
    const person = buildSpecPerson(answer);

    const installed = await runInstall({
      world: world,
      positionals: [NEWEST_RATTLE],
      askPerson: person.askPerson,
    });

    expect(installed).toEqual({
      success: true,
      value: { toolchain: NEWEST_LOCKED, installed: true, proofKit: null, unproved: [fooUnproved], unchecked: [] },
    });
    expect(person.questions).toEqual([`Change the pin of the project to Rattle ${NEWEST_RATTLE}? [y/N]`]);
    expect(reportedEvents).toEqual([fooNotice, downloadEvent]);
    expect(installed.success && toolchainInstallCommand.text(installed.value)).toBe(
      `Installed: the toolchain of Rattle ${NEWEST_RATTLE} for ${TARGET}.`,
    );
    expect(await readJsonFile(buildManifestPath(world))).toMatchObject({ rattle: NEWEST_RATTLE });
  });

  it.each(['n', '', 'yes please'])('changes and downloads nothing with the answer "%s"', async (answer) =>
  {
    const world = await setUpLockedWorld({ pin: PINNED_RATTLE, lockedNames: ['foo'] });
    const before = await readProjectFileTexts(world.folderPath);

    const installed = await runInstall({
      world: world,
      positionals: [NEWEST_RATTLE],
      askPerson: buildSpecPerson(answer).askPerson,
    });

    expect(installed).toMatchObject({ success: false, error: { code: 'confirmation-required' } });
    expect(reportedEvents).toEqual([fooNotice]);
    expect(await readProjectFileTexts(world.folderPath)).toEqual(before);
    expect(archiveRequestPaths).toEqual([]);
    expect(await listStoredToolchainFolderPaths(world.storeRootPath)).toEqual([]);
  });

  it('keeps an edit of the manifest made while the question waits', async () =>
  {
    const world = await setUpLockedWorld({ pin: PINNED_RATTLE, lockedNames: ['foo'] });
    const person = buildSpecPerson('y', () =>
    {
      return writeManifest({
        folderPath: world.folderPath,
        rattle: PINNED_RATTLE,
        unsafeDependencies: { foo: '^1.0.0' },
      });
    });

    const installed = await runInstall({
      world: world,
      positionals: [NEWEST_RATTLE],
      askPerson: person.askPerson,
    });

    expect(installed).toMatchObject({ success: true });
    expect(await readJsonFile(buildManifestPath(world))).toMatchObject({
      rattle: NEWEST_RATTLE,
      unsafeDependencies: { foo: '^1.0.0' },
    });
  });

  it.each([
    {
      title: 'the pin',
      edit: (world: SpecWorld) => writeManifest({ folderPath: world.folderPath, rattle: UNKNOWN_RATTLE }),
      change: 'rattlebell.json holds another pin',
    },
    {
      title: 'the locked packages',
      edit: (world: SpecWorld) => writeLockfile(world.folderPath, buildLockfileOf(['foo', 'bar'])),
      change: 'rattlebell.lock locks other packages',
    },
  ])('writes neither file when $title changed while the question waited', async (testCase) =>
  {
    const world = await setUpLockedWorld({ pin: PINNED_RATTLE, lockedNames: ['foo'] });
    const editedTexts: ProjectFileTexts[] = [];
    const person = buildSpecPerson('y', async () =>
    {
      await testCase.edit(world);
      editedTexts.push(await readProjectFileTexts(world.folderPath));
    });

    const installed = await runInstall({
      world: world,
      positionals: [NEWEST_RATTLE],
      askPerson: person.askPerson,
    });

    expect(installed).toEqual({
      success: false,
      error: {
        code: 'confirmation-required',
        message:
          `The project changed while the command ran: ${testCase.change}. The packages the new pin leaves unproved may differ now, so the command wrote neither rattlebell.json nor rattlebell.lock.`,
        fix:
          `Run \`bell toolchain install ${NEWEST_RATTLE}\` again; the toolchain is in the store already, so it downloads nothing.`,
      },
    });
    expect([await readProjectFileTexts(world.folderPath)]).toEqual(editedTexts);
    expect(await world.toolchains.has(NEWEST_LOCKED)).toBe(true);
  });

  it('keeps the packages locked while it installs, when the pin stays', async () =>
  {
    const world = await setUpLockedWorld({ pin: PINNED_RATTLE, lockedNames: ['foo'] });
    const editedLockfile = buildLockfileOf(['foo', 'bar']);
    const toolchains: ToolchainStore = {
      ...world.toolchains,
      has: async (toolchain) =>
      {
        await writeLockfile(world.folderPath, editedLockfile);

        return world.toolchains.has(toolchain);
      },
    };

    const installed = await runInstall({ world: { ...world, toolchains: toolchains } });

    expect(installed).toMatchObject({ success: true });
    expect(await readJsonFile(buildLockfilePath(world))).toMatchObject({
      packages: editedLockfile.packages,
      toolchain: { rattle: PINNED_RATTLE },
    });
  });

  it('answers integrity-mismatch when the lockfile got another integrity while the question waited', async () =>
  {
    const world = await setUpLockedWorld({ pin: PINNED_RATTLE, lockedNames: ['foo'] });
    const person = buildSpecPerson('y', () =>
    {
      return writeLockfile(world.folderPath, {
        ...buildLockfileOf(['foo']),
        toolchain: { ...NEWEST_LOCKED, integrity: computeIntegrity(OTHER_ARCHIVE_BYTES) },
      });
    });

    const installed = await runInstall({
      world: world,
      positionals: [NEWEST_RATTLE],
      askPerson: person.askPerson,
    });

    expect(installed).toMatchObject({ success: false, error: { code: 'integrity-mismatch' } });
    expect(await readJsonFile(buildManifestPath(world))).toMatchObject({ rattle: PINNED_RATTLE });
  });

  it('lists the unproved packages and goes on without a person', async () =>
  {
    const world = await setUpLockedWorld({ pin: PINNED_RATTLE, lockedNames: ['foo'] });

    const installed = await runInstall({ world: world, positionals: [NEWEST_RATTLE] });

    expect(installed).toMatchObject({ success: true, value: { unproved: [fooUnproved], unchecked: [] } });
    expect(reportedEvents).toEqual([fooNotice, downloadEvent]);
    expect(await readJsonFile(buildManifestPath(world))).toMatchObject({ rattle: NEWEST_RATTLE });
  });

  it('lists a package of unsafeDependencies too', async () =>
  {
    const world = await setUpLockedWorld({
      pin: PINNED_RATTLE,
      lockedNames: ['foo'],
      unsafeDependencies: { foo: '^1.0.0' },
    });

    const installed = await runInstall({ world: world, positionals: [NEWEST_RATTLE] });

    expect(installed).toMatchObject({ success: true, value: { unproved: [fooUnproved] } });
  });

  it('lists and asks for the first pin of a project', async () =>
  {
    const world = await setUpLockedWorld({ pin: null, lockedNames: ['foo'] });
    const person = buildSpecPerson('y');

    const installed = await runInstall({ world: world, askPerson: person.askPerson });

    expect(installed).toMatchObject({ success: true, value: { unproved: [fooUnproved] } });
    expect(person.questions).toHaveLength(1);
  });

  it('lists a package whose index document does not load as unknown, and goes on with a yes', async () =>
  {
    const world = await setUpLockedWorld({ pin: PINNED_RATTLE, lockedNames: ['foo'] });
    fakeRegistry.answerRoute('GET /api/v1/packages/foo/index', [UNREACHABLE_ANSWER]);
    const person = buildSpecPerson('y');

    const installed = await runInstall({
      world: world,
      positionals: [NEWEST_RATTLE],
      askPerson: person.askPerson,
    });

    expect(installed).toMatchObject({ success: true, value: { unproved: [], unchecked: [{ name: 'foo' }] } });
    expect(person.questions).toHaveLength(1);
    expect(reportedEvents).toEqual([fooUnknownNotice, downloadEvent]);
  });

  it('shows and asks nothing when every locked package is proved with the new Rattle', async () =>
  {
    const world = await setUpLockedWorld({ pin: PINNED_RATTLE, lockedNames: ['bar'] });
    const person = buildSpecPerson('n');

    const installed = await runInstall({
      world: world,
      positionals: [NEWEST_RATTLE],
      askPerson: person.askPerson,
    });

    expect(installed).toMatchObject({ success: true, value: emptyPinChangeReport });
    expect(person.questions).toEqual([]);
    expect(reportedEvents).toEqual([downloadEvent]);
  });

  it.each([{ positionals: [] }, { positionals: [PINNED_RATTLE] }])(
    'reads no index document and asks nothing when the pin stays, with the arguments $positionals',
    async (testCase) =>
    {
      const world = await setUpLockedWorld({ pin: PINNED_RATTLE, lockedNames: ['foo'] });
      answerPackageIndex('foo', []);
      const person = buildSpecPerson('n');

      const installed = await runInstall({
        world: world,
        positionals: testCase.positionals,
        askPerson: person.askPerson,
      });

      expect(installed).toMatchObject({ success: true, value: emptyPinChangeReport });
      expect(person.questions).toEqual([]);
      expect(listPackageRequestPaths()).toEqual([]);
    },
  );
});

// Through the real stores, so these wait for the spooled unpack and the integrity record of the proof kit store.
describe('toolchainInstallCommand --proof-kit', () =>
{
  beforeEach(() =>
  {
    resetSpecRegistry([NEWEST_ENTRY_WITH_KIT, PINNED_ENTRY_WITH_KIT]);
  });

  it('installs the toolchain and its proof kit with the compiler and the record, then writes the files', async () =>
  {
    const world = await setUpSpecWorld();
    await writeManifest({ folderPath: world.folderPath, rattle: null });

    const installed = await runInstall({ world: world, isProofKitRequested: true });

    expect(installed).toEqual({
      success: true,
      value: {
        toolchain: NEWEST_LOCKED,
        installed: true,
        proofKit: { integrity: KIT_INTEGRITY, installed: true },
        ...emptyPinChangeReport,
      },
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
    expect(await world.proofKits.loadIntegrity(NEWEST_LOCKED)).toEqual({ success: true, value: KIT_INTEGRITY });
    expect(await readJsonFile(buildLockfilePath(world))).toMatchObject({ toolchain: NEWEST_LOCKED });
  });

  it('finds the toolchain and its proof kit in the store on a second run, and fetches no archive', async () =>
  {
    const world = await setUpSpecWorld();
    await writeManifest({ folderPath: world.folderPath, rattle: null });
    await runInstall({ world: world, isProofKitRequested: true });
    archiveRequestPaths.splice(0);
    answerIndex([NEWEST_ENTRY_WITH_KIT, PINNED_ENTRY_WITH_KIT]);

    const installed = await runInstall({ world: world, isProofKitRequested: true });

    expect(installed).toEqual({
      success: true,
      value: {
        toolchain: NEWEST_LOCKED,
        installed: false,
        proofKit: { integrity: KIT_INTEGRITY, installed: false },
        ...emptyPinChangeReport,
      },
    });
    expect(installed.success && toolchainInstallCommand.text(installed.value)).toBe(
      `Found in the store: the toolchain of Rattle ${NEWEST_RATTLE} for ${TARGET}, and its proof kit.`,
    );
    expect(archiveRequestPaths).toEqual([]);
  });

  it('answers proof-kit-not-found for a toolchain listed without a kit, and changes nothing', async () =>
  {
    const world = await setUpSpecWorld();
    await writeManifest({ folderPath: world.folderPath, rattle: null });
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
    await writeManifest({ folderPath: world.folderPath, rattle: PINNED_RATTLE });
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
      value: {
        toolchain: locked,
        installed: true,
        proofKit: { integrity: KIT_INTEGRITY, installed: true },
        ...emptyPinChangeReport,
      },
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
    await writeManifest({ folderPath: world.folderPath, rattle: PINNED_RATTLE });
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
    await writeManifest({ folderPath: world.folderPath, rattle: PINNED_RATTLE });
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

  it('lists a proof kit installed beside a listed kit not installed, through the real stores', async () =>
  {
    const world = await setUpSpecWorld();
    servedArchives.clear();
    servedArchives.set(archivePathOf(NEWEST_RATTLE), ARCHIVE_BYTES);
    servedArchives.set(kitArchivePathOf(NEWEST_RATTLE), KIT_ARCHIVE_BYTES);
    answerIndex([NEWEST_ENTRY_WITH_KIT, PINNED_ENTRY_WITH_KIT]);
    await runInstall({ world: world, isProofKitRequested: true });
    answerIndex([NEWEST_ENTRY_WITH_KIT, PINNED_ENTRY_WITH_KIT]);

    const listed = await toolchainLsCommand.run(
      { options: {}, positionals: [] },
      buildSpecContext(world, {}),
    );

    expect(listed).toEqual({
      success: true,
      value: {
        toolchains: [
          {
            rattle: NEWEST_RATTLE,
            verifiedAt: NEWEST_VERIFIED_AT,
            installed: true,
            proofKit: 'installed',
            pinned: null,
          },
          {
            rattle: PINNED_RATTLE,
            verifiedAt: PINNED_VERIFIED_AT,
            installed: false,
            proofKit: 'not-installed',
            pinned: null,
          },
        ],
      },
    });
  });

  it.each(PROOF_KIT_STATE_CASES)('shows the proof kit state $state as "$label"', (testCase) =>
  {
    const text = toolchainLsCommand.text({
      toolchains: [
        {
          rattle: NEWEST_RATTLE,
          verifiedAt: NEWEST_VERIFIED_AT,
          installed: false,
          proofKit: testCase.state,
          pinned: null,
        },
      ],
    });

    expect(text).toBe(`${NEWEST_RATTLE}  2026-03-02  not installed  ${testCase.label}`);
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
