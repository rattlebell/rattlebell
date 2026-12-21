import type { Readable } from 'node:stream';

import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { buffer } from 'node:stream/consumers';

import { describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedToolchain } from '@rattlebell/contract/lockfile';
import type { IndexToolchain } from '@rattlebell/contract/toolchains';
import type { Integrity } from '@rattlebell/contract/versions';

import type { CommandContext } from '../command.ts';
import type { ProofKitStore } from '../lib/toolchain-store.ts';
import type { ProofKitInstallResult } from './proof-kit.ts';

import { buildProofKitArchive, PROOF_KIT_FIXTURE_ENTRIES } from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { proofKitArchiveRules } from '@rattlebell/archive/proof-kit-rules';
import { TOOLCHAIN_COMPILER_PATH } from '@rattlebell/archive/toolchain-rules';
import { buildProofKitArchivePath } from '@rattlebell/contract/registry-layout';
import { rattleRevisionSchema, toolchainTargetSchema } from '@rattlebell/contract/toolchains';

import { createPackageStore } from '../lib/store.ts';
import { createToolchainStore } from '../lib/toolchain-store.ts';
import { buildSpecCommandContextFromFetch, SPEC_REGISTRY_URL } from '../testing/command-context.ts';
import { createSpecRattleTree } from '../testing/rattle-tree.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { installProofKit, planProofKitInstall } from './proof-kit.ts';

const TARGET = toolchainTargetSchema.parse('x86_64-linux');
const RATTLE = rattleRevisionSchema.parse('a'.repeat(40));
const TOOLCHAIN: LockedToolchain = {
  rattle: RATTLE,
  target: TARGET,
  integrity: computeIntegrity(Buffer.from('the toolchain archive')),
};
const KIT_ARCHIVE_BYTES = buildProofKitArchive(PROOF_KIT_FIXTURE_ENTRIES);
const KIT_INTEGRITY: Integrity = computeIntegrity(KIT_ARCHIVE_BYTES);
const OTHER_KIT_INTEGRITY: Integrity = computeIntegrity(Buffer.from('a kit built before'));
const KIT_ARCHIVE_URL = `${SPEC_REGISTRY_URL}${
  buildProofKitArchivePath({ target: TARGET, rattle: RATTLE, proofKitIntegrity: KIT_INTEGRITY })
}`;
const COMPILER_TEXT = '#!/bin/sh\necho rattle\n';
const ACTIVITY_LABEL = `Downloading and unpacking the proof kit of Rattle ${RATTLE}, ${KIT_ARCHIVE_BYTES.length} bytes`;

// The kit it lists has the integrity given and the size of the fixture archive; null lists none.
const buildIndexToolchain = (kitIntegrity: Integrity | null): IndexToolchain =>
{
  const finishedAt = '2026-03-02T10:00:00.000Z';
  const build = { id: 'build-1', availabilityZone: 'zone-a', cpuModel: 'Test CPU', finishedAt: finishedAt };
  const indexToolchain: IndexToolchain = {
    rattle: TOOLCHAIN.rattle,
    target: TOOLCHAIN.target,
    integrity: TOOLCHAIN.integrity,
    sizeBytes: 1000,
    verifiedAt: finishedAt,
    builds: [build],
  };

  if (kitIntegrity !== null)
  {
    indexToolchain.proofKit = { integrity: kitIntegrity, sizeBytes: KIT_ARCHIVE_BYTES.length, build: build };
  }

  return indexToolchain;
};

type ReplaceCall = {
  key: LockedToolchain;
  archiveBytes: Buffer;
  expectedIntegrity: Integrity;
  expectedSizeBytes: number;
};

type FakeProofKitStore = {
  store: ProofKitStore;
  replaceCalls: ReplaceCall[];
  // The recorded integrity of each kit that stands, by its folder.
  recordedIntegrities: Map<string, Integrity | null>;
};

// A store that keeps the records in memory and the trees on disk: its replace drains the archive, writes a whole
// Rattle tree without the compiler and without the paths given, and runs prepareTree on it as the real store does.
const createFakeProofKitStore = (params: {
  rootFolderPath: string;
  // Relative to the tree.
  missingTreePaths: string[];
}): FakeProofKitStore =>
{
  const replaceCalls: ReplaceCall[] = [];
  const recordedIntegrities = new Map<string, Integrity | null>();

  const getFolderPath = (key: LockedToolchain): string =>
  {
    return join(params.rootFolderPath, key.target, key.rattle);
  };

  const replace = async (replaceParams: {
    key: LockedToolchain;
    archive: Readable;
    expectedIntegrity: Integrity;
    expectedSizeBytes: number;
    prepareTree: (treeFolderPath: string) => Promise<BellResult<null>>;
  }): Promise<BellResult<{ folderPath: string; }>> =>
  {
    replaceCalls.push({
      key: replaceParams.key,
      archiveBytes: await buffer(replaceParams.archive),
      expectedIntegrity: replaceParams.expectedIntegrity,
      expectedSizeBytes: replaceParams.expectedSizeBytes,
    });

    const treeFolderPath = join(params.rootFolderPath, '.unpack-spec');
    await createSpecRattleTree(treeFolderPath);

    for (const treePath of [TOOLCHAIN_COMPILER_PATH, ...params.missingTreePaths])
    {
      await rm(join(treeFolderPath, treePath), { recursive: true });
    }

    const prepared = await replaceParams.prepareTree(treeFolderPath);

    if (!prepared.success)
    {
      return prepared;
    }

    const folderPath = getFolderPath(replaceParams.key);
    await rm(folderPath, { recursive: true, force: true });
    await mkdir(dirname(folderPath), { recursive: true });
    await rename(treeFolderPath, folderPath);
    recordedIntegrities.set(folderPath, replaceParams.expectedIntegrity);

    return { success: true, value: { folderPath: folderPath } };
  };

  const store: ProofKitStore = {
    rootFolderPath: params.rootFolderPath,
    has: (key) => Promise.resolve(recordedIntegrities.has(getFolderPath(key))),
    getFolderPath: getFolderPath,
    loadIntegrity: (key) =>
    {
      return Promise.resolve({ success: true, value: recordedIntegrities.get(getFolderPath(key)) ?? null });
    },
    replace: replace,
  };

  return { store: store, replaceCalls: replaceCalls, recordedIntegrities: recordedIntegrities };
};

type StandingKit = 'none' | 'complete' | 'incomplete';

type SpecWorld = {
  context: CommandContext;
  proofKits: FakeProofKitStore;
  // In order: `request <url>` for each request, `report <label>` for each reported activity.
  log: string[];
  compilerPath: string;
};

const setUpSpecWorld = async (params: {
  standingKit: StandingKit;
  recordedIntegrity: Integrity | null;
  missingTreePaths: string[];
}): Promise<SpecWorld> =>
{
  const log: string[] = [];
  const toolchains = createToolchainStore(await createTemporaryFolder());
  const proofKits = createFakeProofKitStore({
    rootFolderPath: await createTemporaryFolder(),
    missingTreePaths: params.missingTreePaths,
  });
  const compilerPath = join(toolchains.getFolderPath(TOOLCHAIN), TOOLCHAIN_COMPILER_PATH);
  await mkdir(dirname(compilerPath), { recursive: true });
  await writeFile(compilerPath, COMPILER_TEXT);
  await chmod(compilerPath, 0o755);

  const kitFolderPath = proofKits.store.getFolderPath(TOOLCHAIN);

  if (params.standingKit === 'complete')
  {
    await createSpecRattleTree(kitFolderPath);
  }

  if (params.standingKit === 'incomplete')
  {
    await mkdir(kitFolderPath, { recursive: true });
  }

  if (params.standingKit !== 'none')
  {
    proofKits.recordedIntegrities.set(kitFolderPath, params.recordedIntegrity);
  }

  const context = buildSpecCommandContextFromFetch({
    cwd: '/nowhere/cwd',
    env: {},
    fetch: (input) =>
    {
      if (typeof input !== 'string')
      {
        throw new Error('The registry client passes each URL as a string.');
      }

      log.push(`request ${input}`);

      const answer = input === KIT_ARCHIVE_URL
        ? new Response(KIT_ARCHIVE_BYTES)
        : new Response('', { status: 404 });

      return Promise.resolve(answer);
    },
    store: createPackageStore('/nowhere/store'),
    toolchains: toolchains,
    proofKits: proofKits.store,
    report: (event) =>
    {
      log.push(event.kind === 'activity' ? `report ${event.label}` : `report ${event.kind}`);
    },
  });

  return { context: context, proofKits: proofKits, log: log, compilerPath: compilerPath };
};

const planAndInstallProofKit = async (
  world: SpecWorld,
  indexToolchain: IndexToolchain,
): Promise<BellResult<ProofKitInstallResult>> =>
{
  const plan = await planProofKitInstall({
    proofKits: world.context.proofKits,
    toolchain: TOOLCHAIN,
    indexToolchain: indexToolchain,
  });

  if (!plan.success)
  {
    return plan;
  }

  return installProofKit({ context: world.context, toolchain: TOOLCHAIN, plan: plan.value });
};

const REPLACE_CASES: {
  state: string;
  standingKit: StandingKit;
  recordedIntegrity: Integrity | null;
}[] = [
  { state: 'not installed', standingKit: 'none', recordedIntegrity: null },
  { state: 'outdated', standingKit: 'complete', recordedIntegrity: OTHER_KIT_INTEGRITY },
  { state: 'without a record', standingKit: 'complete', recordedIntegrity: null },
  { state: 'incomplete', standingKit: 'incomplete', recordedIntegrity: KIT_INTEGRITY },
];

const NOT_LISTED_CASES: {
  state: string;
  standingKit: StandingKit;
}[] = [
  { state: 'none', standingKit: 'none' },
  { state: 'unlisted', standingKit: 'complete' },
];

describe('installProofKit', () =>
{
  it('answers installed false for the listed kit that stands complete, and fetches nothing', async () =>
  {
    const world = await setUpSpecWorld({
      standingKit: 'complete',
      recordedIntegrity: KIT_INTEGRITY,
      missingTreePaths: [],
    });

    const installed = await planAndInstallProofKit(world, buildIndexToolchain(KIT_INTEGRITY));

    expect(installed).toEqual({ success: true, value: { integrity: KIT_INTEGRITY, installed: false } });
    expect(world.log).toEqual([]);
    expect(world.proofKits.replaceCalls).toEqual([]);
  });

  it.each(REPLACE_CASES)('replaces a kit $state with the listed one, the compiler linked in', async (testCase) =>
  {
    const world = await setUpSpecWorld({
      standingKit: testCase.standingKit,
      recordedIntegrity: testCase.recordedIntegrity,
      missingTreePaths: [],
    });

    const installed = await planAndInstallProofKit(world, buildIndexToolchain(KIT_INTEGRITY));

    expect(installed).toEqual({ success: true, value: { integrity: KIT_INTEGRITY, installed: true } });
    expect(world.proofKits.replaceCalls).toEqual([{
      key: TOOLCHAIN,
      archiveBytes: KIT_ARCHIVE_BYTES,
      expectedIntegrity: KIT_INTEGRITY,
      expectedSizeBytes: KIT_ARCHIVE_BYTES.length,
    }]);

    const kitCompilerPath = join(world.proofKits.store.getFolderPath(TOOLCHAIN), TOOLCHAIN_COMPILER_PATH);
    const kitCompilerStats = await stat(kitCompilerPath);

    expect(await readFile(kitCompilerPath, 'utf8')).toBe(COMPILER_TEXT);
    expect(kitCompilerStats.mode & 0o777).toBe(0o755);
    expect(kitCompilerStats.ino).toBe((await stat(world.compilerPath)).ino);
  });

  it('reports one activity before it requests the archive', async () =>
  {
    const world = await setUpSpecWorld({ standingKit: 'none', recordedIntegrity: null, missingTreePaths: [] });

    await planAndInstallProofKit(world, buildIndexToolchain(KIT_INTEGRITY));

    expect(world.log).toEqual([`report ${ACTIVITY_LABEL}`, `request ${KIT_ARCHIVE_URL}`]);
  });

  it.each(NOT_LISTED_CASES)('answers proof-kit-not-found for the state $state, and writes nothing', async (testCase) =>
  {
    const world = await setUpSpecWorld({
      standingKit: testCase.standingKit,
      recordedIntegrity: OTHER_KIT_INTEGRITY,
      missingTreePaths: [],
    });

    const installed = await planAndInstallProofKit(world, buildIndexToolchain(null));

    expect(installed).toEqual({
      success: false,
      error: {
        code: 'proof-kit-not-found',
        message: `The registry has built no proof kit for the toolchain of Rattle ${RATTLE} for ${TARGET} yet.`,
        fix:
          'Run the command again once `bell toolchain ls` shows a kit for it, or set RATTLE_HOME to the folder rattle of a checkout of the Rattle repository in which Rattle was built and its results recorded with `bazel build --define checked=record`.',
      },
    });
    expect(world.log).toEqual([]);
    expect(world.proofKits.replaceCalls).toEqual([]);
  });

  it('refuses an unpacked kit that lacks a path a verified build needs, and leaves the kit that stood', async () =>
  {
    const world = await setUpSpecWorld({
      standingKit: 'complete',
      recordedIntegrity: OTHER_KIT_INTEGRITY,
      missingTreePaths: ['bazel/rules.bzl', 'build/checked'],
    });
    const kitFolderPath = world.proofKits.store.getFolderPath(TOOLCHAIN);

    const installed = await planAndInstallProofKit(world, buildIndexToolchain(KIT_INTEGRITY));

    expect(installed).toEqual({
      success: false,
      error: {
        code: 'rattle-tree-incomplete',
        message:
          `The Rattle tree ${kitFolderPath} lacks what a verified build needs: bazel/rules.bzl (a file), build/checked (a folder).`,
        fix: proofKitArchiveRules.formatFix({
          kind: 'entries-missing',
          entryPaths: ['bazel/rules.bzl', 'build/checked'],
        }),
      },
    });
    expect(world.proofKits.recordedIntegrities.get(kitFolderPath)).toBe(OTHER_KIT_INTEGRITY);
  });

  it('stops with the error of a failed read of the record of the kit that stands, and fetches nothing', async () =>
  {
    const world = await setUpSpecWorld({
      standingKit: 'complete',
      recordedIntegrity: KIT_INTEGRITY,
      missingTreePaths: [],
    });
    const readError: BellError = {
      code: 'file-system-failed',
      message: 'rattlebell could not read the integrity record of the proof kit.',
      fix: 'Check the permissions of the store, then run the command again.',
    };
    world.proofKits.store.loadIntegrity = () => Promise.resolve({ success: false, error: readError });

    const installed = await planAndInstallProofKit(world, buildIndexToolchain(KIT_INTEGRITY));

    expect(installed).toEqual({ success: false, error: readError });
    expect(world.log).toEqual([]);
    expect(world.proofKits.replaceCalls).toEqual([]);
  });

  it('answers proof-kit-not-found when the registry holds no archive of the listed kit', async () =>
  {
    const world = await setUpSpecWorld({ standingKit: 'none', recordedIntegrity: null, missingTreePaths: [] });

    const installed = await planAndInstallProofKit(world, buildIndexToolchain(OTHER_KIT_INTEGRITY));

    expect(installed).toMatchObject({ success: false, error: { code: 'proof-kit-not-found' } });
    expect(world.proofKits.replaceCalls).toEqual([]);
  });
});
