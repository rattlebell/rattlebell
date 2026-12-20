import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { beforeEach, describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { LockedToolchain, Lockfile } from '@rattlebell/contract/lockfile';
import type { IndexToolchain, RattleRevision, ToolchainIndexDocument } from '@rattlebell/contract/toolchains';
import type { Integrity } from '@rattlebell/contract/versions';

import type { CommandContext, CommandEvent } from '../command.ts';
import type { ToolchainStore } from '../lib/toolchain-store.ts';
import type { ToolchainInstallResult } from './toolchain.ts';

import { buildToolchainTarball, TOOLCHAIN_FIXTURE_ENTRIES } from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME, manifestSchema } from '@rattlebell/contract/manifest';
import { rattleRevisionSchema } from '@rattlebell/contract/toolchains';

import { saveLockfile } from '../lib/lockfile.ts';
import { saveManifest } from '../lib/project.ts';
import { createPackageStore } from '../lib/store.ts';
import { createToolchainStore } from '../lib/toolchain-store.ts';
import { buildSpecCommandContextFromFetch } from '../testing/command-context.ts';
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

const buildIndexDocument = (toolchains: IndexToolchain[]): ToolchainIndexDocument =>
{
  return { toolchains: toolchains };
};

const archivePathOf = (rattle: RattleRevision): string =>
{
  return `/registry/toolchains/${TARGET}/${rattle}.tgz`;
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
};

const setUpSpecWorld = async (): Promise<SpecWorld> =>
{
  const folderPath = await createTemporaryFolder();
  const storeRootPath = await createTemporaryFolder();

  return { folderPath: folderPath, storeRootPath: storeRootPath, toolchains: createToolchainStore(storeRootPath) };
};

const buildSpecContext = (world: SpecWorld, env: Record<string, string>): CommandContext =>
{
  return buildSpecCommandContextFromFetch({
    cwd: world.folderPath,
    env: env,
    fetch: fetchRegistry,
    store: createPackageStore('/nowhere/store'),
    toolchains: world.toolchains,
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
}): Promise<BellResult<ToolchainInstallResult>> =>
{
  return toolchainInstallCommand.run(
    {
      options: { 'proof-kit': false, 'frozen-lockfile': params.frozen ?? null },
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

    expect(installed).toEqual({ success: true, value: { toolchain: locked, installed: true } });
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

    expect(installed).toEqual({ success: true, value: { toolchain: locked, installed: true } });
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
      },
    });
    expect(await world.toolchains.has(NEWEST_LOCKED)).toBe(true);
    expect(await readdir(world.folderPath)).toEqual([]);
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
          { rattle: NEWEST_RATTLE, verifiedAt: NEWEST_VERIFIED_AT, installed: true, pinned: false },
          { rattle: PINNED_RATTLE, verifiedAt: PINNED_VERIFIED_AT, installed: false, pinned: true },
        ],
      },
    });
    expect(listed.success && toolchainLsCommand.text(listed.value)).toBe(
      `${NEWEST_RATTLE}  2026-03-02  installed\n${PINNED_RATTLE}  2026-02-01  not installed  pinned`,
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
          { rattle: NEWEST_RATTLE, verifiedAt: NEWEST_VERIFIED_AT, installed: false, pinned: null },
          { rattle: PINNED_RATTLE, verifiedAt: PINNED_VERIFIED_AT, installed: false, pinned: null },
        ],
      },
    });
    expect(listed.success && toolchainLsCommand.text(listed.value)).toBe(
      `${NEWEST_RATTLE}  2026-03-02  not installed\n${PINNED_RATTLE}  2026-02-01  not installed`,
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
