import { stat } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { BellError } from '@rattlebell/contract/errors';
import type { ImportedToolchain, ListedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';

import type { ReportCommandEvent } from '../command.ts';
import type { CompilerStore } from '../lib/compiler-store.ts';
import type { ToolchainRegistry } from './project-toolchain.ts';

import {
  buildZstdArchive,
  compilerBuildFixtureEntries,
  compilerProofKitFixtureEntries,
} from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { buildSpecFoundationCompiler, SPEC_FOUNDATION_COMMIT } from '@rattlebell/contract/compilers.fixtures';
import {
  buildSpecImportedToolchain,
  buildSpecIntegrity,
  SPEC_COMPILER_INTEGRITY,
} from '@rattlebell/contract/listed-toolchains.fixtures';

import { createCompilerStore, toLockedBuild } from '../lib/compiler-store.ts';
import { getSpecError } from '../testing/bell-result.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { installBuildToolchain, installProofToolchain } from './project-toolchain.ts';

const COMPILER = buildSpecFoundationCompiler();
const COMPILER_TEXT = 'Rattle Foundation 0.1.0-preview.3';
const BUILD_BYTES = buildZstdArchive(compilerBuildFixtureEntries);
const PROOF_KIT_BYTES = buildZstdArchive(compilerProofKitFixtureEntries);
const OTHER_INTEGRITY = buildSpecIntegrity('x');
const LOCKED = {
  compiler: COMPILER,
  compilerIntegrity: SPEC_COMPILER_INTEGRITY,
  buildIntegrity: computeIntegrity(BUILD_BYTES),
  proofKitIntegrity: computeIntegrity(PROOF_KIT_BYTES),
};
const LOCKED_WITHOUT_KIT = toLockedBuild(LOCKED);
const LISTED: ImportedToolchain = {
  ...buildSpecImportedToolchain({
    compiler: COMPILER,
    importedAt: '2026-12-21T10:00:00.000Z',
    proofKit: { integrity: LOCKED.proofKitIntegrity, sizeBytes: PROOF_KIT_BYTES.length },
  }),
  archives: {
    build: { integrity: LOCKED.buildIntegrity, sizeBytes: BUILD_BYTES.length },
    proofKit: { integrity: LOCKED.proofKitIntegrity, sizeBytes: PROOF_KIT_BYTES.length },
  },
};
const LIST_REQUEST = 'request list';
const BUILD_LOG = [
  `activity Downloading and unpacking the toolchain of ${COMPILER_TEXT}`,
  `request build ${LOCKED.buildIntegrity}`,
];
const PROOF_KIT_LOG = [
  `notice A proof needs the proof kit of ${COMPILER_TEXT}, which is not in the store yet: bell downloads ${PROOF_KIT_BYTES.length} bytes.`,
  `activity Downloading and unpacking the proof kit of ${COMPILER_TEXT}`,
  `request proof-kit ${LOCKED.proofKitIntegrity}`,
];
const MISMATCH_FIX =
  'Check where rattlebell.lock got its integrity; remove its toolchain entry only once you trust the registry, then run the command again.';

type SpecWorld = {
  compilers: CompilerStore;
  registry: ToolchainRegistry;
  report: ReportCommandEvent;
  // Each request and each reported event, in order.
  log: string[];
};

const setUpSpecWorld = async (params: {
  toolchains: ListedToolchain[];
  proofKitBytes?: Buffer;
}): Promise<SpecWorld> =>
{
  const log: string[] = [];

  return {
    compilers: createCompilerStore(await createTemporaryFolder()),
    registry: {
      toolchains: {
        getToolchainList: () =>
        {
          log.push(LIST_REQUEST);

          return Promise.resolve({ success: true, value: { toolchains: params.toolchains } });
        },
      },
      fetchCompilerArchive: (archive) =>
      {
        log.push(`request ${archive.kind} ${archive.integrity}`);
        const bytes = archive.kind === 'build' ? BUILD_BYTES : params.proofKitBytes ?? PROOF_KIT_BYTES;

        return Promise.resolve({ success: true, value: new Response(bytes) });
      },
    },
    report: (event) =>
    {
      switch (event.kind)
      {
        case 'activity':
          log.push(`activity ${event.label}`);
          break;
        case 'notice':
          log.push(`notice ${event.text}`);
          break;
        case 'device-code':
        case 'compiler-output':
          throw new Error(`An install of a toolchain reports no ${event.kind}.`);
      }
    },
    log: log,
  };
};

const listWithArchives = (archives: Partial<ImportedToolchain['archives']>): ListedToolchain[] =>
{
  return [{ ...LISTED, archives: { ...LISTED.archives, ...archives } }];
};

describe('installBuildToolchain', () =>
{
  it('downloads the build alone after one read of the list, then takes it from the store without a request', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [LISTED] });
    const toolchain = {
      compiler: COMPILER,
      integrities: {
        compilerIntegrity: LOCKED.compilerIntegrity,
        buildIntegrity: LOCKED.buildIntegrity,
        proofKitIntegrity: null,
      },
      buildFolderPath: world.compilers.getFolderPath(LOCKED_WITHOUT_KIT),
    };

    const installed = await installBuildToolchain({ ...world, toolchain: LOCKED });

    expect(installed).toEqual({ success: true, value: { toolchain: toolchain, isBuildDownloaded: true } });
    expect((await stat(join(toolchain.buildFolderPath, 'rattle'))).isFile()).toBe(true);
    expect(world.log).toEqual([LIST_REQUEST, ...BUILD_LOG]);

    world.log.splice(0);
    const again = await installBuildToolchain({ ...world, toolchain: LOCKED });

    expect(again).toEqual({ success: true, value: { toolchain: toolchain, isBuildDownloaded: false } });
    expect(world.log).toEqual([]);
  });

  it('takes a build whose proof kit the registry lists with another integrity', async () =>
  {
    const world = await setUpSpecWorld({
      toolchains: listWithArchives({ proofKit: { integrity: OTHER_INTEGRITY, sizeBytes: 1 } }),
    });

    expect((await installBuildToolchain({ ...world, toolchain: LOCKED })).success).toBe(true);
  });

  it('answers the failure of the list and downloads nothing', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [LISTED] });
    const error: BellError = { code: 'registry-unreachable', message: 'No answer.', fix: 'Check the network.' };
    world.registry.toolchains.getToolchainList = () => Promise.resolve({ success: false, error: error });

    expect(await installBuildToolchain({ ...world, toolchain: LOCKED })).toEqual({ success: false, error: error });
    expect(world.log).toEqual([]);
  });

  it('answers the failure of the download and leaves no folder', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [LISTED] });
    const error: BellError = { code: 'toolchain-unavailable', message: 'No archive.', fix: 'Run it again.' };
    world.registry.fetchCompilerArchive = () => Promise.resolve({ success: false, error: error });

    expect(await installBuildToolchain({ ...world, toolchain: LOCKED })).toEqual({ success: false, error: error });
    expect(await world.compilers.has(LOCKED_WITHOUT_KIT)).toBe(false);
  });

  it('names the newest installable toolchain when the registry does not list the locked one', async () =>
  {
    const newer = { ...LISTED, compiler: buildSpecFoundationCompiler('0.2.0', 'f'.repeat(40)) };
    const world = await setUpSpecWorld({ toolchains: [newer] });

    expect(getSpecError(await installBuildToolchain({ ...world, toolchain: LOCKED }))).toEqual({
      code: 'toolchain-not-found',
      message:
        `The registry lists no toolchain of ${COMPILER_TEXT} at the commit ${SPEC_FOUNDATION_COMMIT} for x86_64-linux, which rattlebell.lock locks.`,
      fix:
        'Install the newest toolchain with `bell toolchain install rattle-foundation@0.2.0`, or pick another from `bell toolchain ls`.',
    });
    expect(world.log).toEqual([LIST_REQUEST]);
  });

  it('names no toolchain to install when the registry lists none', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [] });

    expect(getSpecError(await installBuildToolchain({ ...world, toolchain: LOCKED }))).toMatchObject({
      code: 'toolchain-not-found',
      fix: 'Run the command again once `bell toolchain ls` lists a toolchain.',
    });
  });
});

describe('installProofToolchain', () =>
{
  it('downloads both archives into one folder after one read of the list, the size of the proof kit named first', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [LISTED] });
    const releaseFolderPath = world.compilers.getFolderPath(LOCKED);
    const toolchain = {
      compiler: COMPILER,
      integrities: {
        compilerIntegrity: LOCKED.compilerIntegrity,
        buildIntegrity: LOCKED.buildIntegrity,
        proofKitIntegrity: LOCKED.proofKitIntegrity,
      },
      buildFolderPath: releaseFolderPath,
      proofKitFolderPath: releaseFolderPath,
    };

    const installed = await installProofToolchain({ ...world, toolchain: LOCKED });

    expect(installed).toEqual({
      success: true,
      value: { toolchain: toolchain, isBuildDownloaded: true, isProofKitDownloaded: true },
    });
    expect((await stat(join(releaseFolderPath, 'rattle'))).isFile()).toBe(true);
    expect((await stat(join(releaseFolderPath, 'prove'))).isDirectory()).toBe(true);
    expect(world.log).toEqual([LIST_REQUEST, ...BUILD_LOG, ...PROOF_KIT_LOG]);

    world.log.splice(0);
    const again = await installProofToolchain({ ...world, toolchain: LOCKED });

    expect(again).toEqual({
      success: true,
      value: { toolchain: toolchain, isBuildDownloaded: false, isProofKitDownloaded: false },
    });
    expect(world.log).toEqual([]);
  });

  it('downloads the proof kit alone when the store holds the build', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [LISTED] });
    await installBuildToolchain({ ...world, toolchain: LOCKED });
    world.log.splice(0);

    const installed = await installProofToolchain({ ...world, toolchain: LOCKED });

    expect(installed).toMatchObject({
      success: true,
      value: { isBuildDownloaded: false, isProofKitDownloaded: true },
    });
    expect(world.log).toEqual([LIST_REQUEST, ...PROOF_KIT_LOG]);
  });

  it('refuses a lock entry without a proof kit before any request', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [LISTED] });

    expect(getSpecError(await installProofToolchain({ ...world, toolchain: LOCKED_WITHOUT_KIT }))).toEqual({
      code: 'proof-kit-not-found',
      message: `rattlebell.lock locks no proof kit for ${COMPILER_TEXT}, and a proof needs one.`,
      fix:
        'Run `bell toolchain install`, which locks the proof kit once the registry lists one, then run the command again.',
    });
    expect(world.log).toEqual([]);
  });

  it.each<{ title: string; locked: LockedCompilerToolchain; message: string; }>([
    {
      title: 'build',
      locked: { ...LOCKED, buildIntegrity: OTHER_INTEGRITY },
      message:
        `rattlebell.lock locks the toolchain of ${COMPILER_TEXT} with the integrity ${OTHER_INTEGRITY}, but the registry lists ${LOCKED.buildIntegrity}.`,
    },
    {
      title: 'proof kit',
      locked: { ...LOCKED, proofKitIntegrity: OTHER_INTEGRITY },
      message:
        `rattlebell.lock locks the proof kit of ${COMPILER_TEXT} with the integrity ${OTHER_INTEGRITY}, but the registry lists ${LOCKED.proofKitIntegrity}.`,
    },
  ])('refuses a $title the registry lists with another integrity before any download', async (testCase) =>
  {
    const world = await setUpSpecWorld({ toolchains: [LISTED] });

    expect(getSpecError(await installProofToolchain({ ...world, toolchain: testCase.locked }))).toEqual({
      code: 'integrity-mismatch',
      message: testCase.message,
      fix: MISMATCH_FIX,
    });
    expect(world.log).toEqual([LIST_REQUEST]);
  });

  it('refuses a locked proof kit the registry lists no more before any download', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: listWithArchives({ proofKit: null }) });

    expect(getSpecError(await installProofToolchain({ ...world, toolchain: LOCKED }))).toMatchObject({
      code: 'proof-kit-not-found',
      message: `rattlebell.lock locks the proof kit of ${COMPILER_TEXT}, but the registry lists none for it.`,
    });
    expect(world.log).toEqual([LIST_REQUEST]);
  });

  it('refuses a proof kit of other bytes, and keeps the build without a folder of the release', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [LISTED], proofKitBytes: BUILD_BYTES });

    const refused = await installProofToolchain({ ...world, toolchain: LOCKED });

    expect(getSpecError(refused).code).toBe('integrity-mismatch');
    expect(await world.compilers.has(LOCKED)).toBe(false);
    expect(await world.compilers.has(LOCKED_WITHOUT_KIT)).toBe(true);
  });
});
