import { stat } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { BellError } from '@rattlebell/contract/errors';
import type { ImportedToolchain, ListedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';

import type { ReportCommandEvent } from '../command.ts';
import type { CompilerStore } from '../lib/compiler-store.ts';
import type { ToolchainRegistry } from './project-toolchain.ts';

import { buildSpecFoundationCompiler, SPEC_FOUNDATION_COMMIT } from '@rattlebell/contract/compilers.fixtures';
import { buildSpecIntegrity } from '@rattlebell/contract/listed-toolchains.fixtures';

import { createCompilerStore, toLockedBuild } from '../lib/compiler-store.ts';
import { formatByteSize } from '../lib/format-byte-size.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  specBuildBytes,
  specListedRelease,
  specLockedMacBuild,
  specLockedRelease,
  specProofKitBytes,
} from '../testing/compiler-release.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import {
  findMissingArchiveTexts,
  installBuildToolchain,
  installFormatToolchain,
  installIntoStore,
  installProofToolchain,
  toArchivesKey,
} from './project-toolchain.ts';

const COMPILER_TEXT = 'Rattle Foundation 0.1.0-preview.3';
const otherIntegrity = buildSpecIntegrity('x');
const lockedBuild = toLockedBuild(specLockedRelease);
const LIST_REQUEST = 'request list';
const buildLog = [
  `activity Downloading and unpacking the toolchain of ${COMPILER_TEXT}`,
  `request build ${specLockedRelease.buildIntegrity}`,
];
const proofKitLog = [
  `notice A proof needs the proof kit of ${COMPILER_TEXT}, which is not in the store yet: bell downloads ${
    formatByteSize(specProofKitBytes.length)
  }.`,
  `activity Downloading and unpacking the proof kit of ${COMPILER_TEXT}`,
  `request proof-kit ${specLockedRelease.proofKitIntegrity}`,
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
        const bytes = archive.kind === 'build' ? specBuildBytes : params.proofKitBytes ?? specProofKitBytes;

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
  return [{ ...specListedRelease, archives: { ...specListedRelease.archives, ...archives } }];
};

describe('toArchivesKey', () =>
{
  it('leaves the proof kit out of the key of a build', () =>
  {
    expect(toArchivesKey(specLockedRelease, 'build')).toEqual({ success: true, value: lockedBuild });
  });

  it('takes the whole release for a proof', () =>
  {
    expect(toArchivesKey(specLockedRelease, 'release')).toEqual({ success: true, value: specLockedRelease });
  });

  it('answers proof-kit-not-found for a proof where the lockfile locks no proof kit', () =>
  {
    expect(getSpecError(toArchivesKey(lockedBuild, 'release')).code).toBe('proof-kit-not-found');
  });
});

describe('findMissingArchiveTexts', () =>
{
  it('names both parts of a release for an empty store, and the build alone for a build', async () =>
  {
    const { compilers } = await setUpSpecWorld({ toolchains: [] });

    expect(await findMissingArchiveTexts(compilers, specLockedRelease)).toEqual([
      `the toolchain of ${COMPILER_TEXT}`,
      `the proof kit of ${COMPILER_TEXT}`,
    ]);
    expect(await findMissingArchiveTexts(compilers, lockedBuild)).toEqual([`the toolchain of ${COMPILER_TEXT}`]);
    expect(await findMissingArchiveTexts(compilers, toLockedBuild(specLockedMacBuild))).toEqual([
      `the toolchain of ${COMPILER_TEXT} for macOS on Apple silicon`,
    ]);
  });

  it('names the proof kit alone beside a stored build, and nothing once the store holds the release', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    getSpecValue(await installBuildToolchain({ ...world, toolchain: specLockedRelease }));

    expect(await findMissingArchiveTexts(world.compilers, lockedBuild)).toEqual([]);
    expect(await findMissingArchiveTexts(world.compilers, specLockedRelease)).toEqual([
      `the proof kit of ${COMPILER_TEXT}`,
    ]);

    getSpecValue(await installProofToolchain({ ...world, toolchain: specLockedRelease }));

    expect(await findMissingArchiveTexts(world.compilers, specLockedRelease)).toEqual([]);
  });
});

describe('installIntoStore', () =>
{
  it('says of each part whether it was downloaded', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const install = (isProofKitWanted: boolean): ReturnType<typeof installIntoStore> =>
    {
      return installIntoStore({ context: world, toolchain: specLockedRelease, isProofKitWanted: isProofKitWanted });
    };

    expect(getSpecValue(await install(false))).toEqual({
      toolchain: specLockedRelease,
      installed: true,
      proofKit: null,
    });
    expect(getSpecValue(await install(true))).toMatchObject({ installed: false, proofKit: { installed: true } });
    expect(getSpecValue(await install(true))).toMatchObject({ installed: false, proofKit: { installed: false } });
  });
});

describe('installBuildToolchain', () =>
{
  it('downloads the build alone after one read of the list, then takes it from the store without a request', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const toolchain = {
      compiler: specLockedRelease.compiler,
      integrities: {
        compilerIntegrity: specLockedRelease.compilerIntegrity,
        buildIntegrity: specLockedRelease.buildIntegrity,
        proofKitIntegrity: null,
      },
      folderPath: world.compilers.getFolderPath(lockedBuild),
    };

    const installed = await installBuildToolchain({ ...world, toolchain: specLockedRelease });

    expect(installed).toEqual({ success: true, value: { toolchain: toolchain, isBuildDownloaded: true } });
    expect((await stat(join(toolchain.folderPath, 'rattle'))).isFile()).toBe(true);
    expect(world.log).toEqual([LIST_REQUEST, ...buildLog]);

    world.log.splice(0);
    const again = await installBuildToolchain({ ...world, toolchain: specLockedRelease });

    expect(again).toEqual({ success: true, value: { toolchain: toolchain, isBuildDownloaded: false } });
    expect(world.log).toEqual([]);
  });

  it('takes a build whose proof kit the registry lists with another integrity', async () =>
  {
    const world = await setUpSpecWorld({
      toolchains: listWithArchives({ proofKit: { integrity: otherIntegrity, sizeBytes: 1 } }),
    });

    expect((await installBuildToolchain({ ...world, toolchain: specLockedRelease })).success).toBe(true);
  });

  it('answers the failure of the list and downloads nothing', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const error: BellError = { code: 'registry-unreachable', message: 'No answer.', fix: 'Check the network.' };
    world.registry.toolchains.getToolchainList = () => Promise.resolve({ success: false, error: error });

    expect(await installBuildToolchain({ ...world, toolchain: specLockedRelease })).toEqual({
      success: false,
      error: error,
    });
    expect(world.log).toEqual([]);
  });

  it('answers the failure of the download and leaves no folder', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const error: BellError = { code: 'toolchain-unavailable', message: 'No archive.', fix: 'Run it again.' };
    world.registry.fetchCompilerArchive = () => Promise.resolve({ success: false, error: error });

    expect(await installBuildToolchain({ ...world, toolchain: specLockedRelease })).toEqual({
      success: false,
      error: error,
    });
    expect(await world.compilers.has(lockedBuild)).toBe(false);
  });

  it('names the newest installable toolchain when the registry does not list the locked one', async () =>
  {
    const newer = { ...specListedRelease, compiler: buildSpecFoundationCompiler('0.2.0', 'f'.repeat(40)) };
    const world = await setUpSpecWorld({ toolchains: [newer] });

    expect(getSpecError(await installBuildToolchain({ ...world, toolchain: specLockedRelease }))).toEqual({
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

    expect(getSpecError(await installBuildToolchain({ ...world, toolchain: specLockedRelease }))).toMatchObject({
      code: 'toolchain-not-found',
      fix: 'Run the command again once `bell toolchain ls` lists a toolchain.',
    });
  });
});

describe('installFormatToolchain', () =>
{
  it('downloads the build alone where the store holds nothing', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });

    const installed = getSpecValue(await installFormatToolchain({ ...world, toolchain: specLockedRelease }));

    expect(installed.toolchain).toMatchObject({
      integrities: { proofKitIntegrity: null },
      folderPath: world.compilers.getFolderPath(lockedBuild),
    });
    expect(world.log).toEqual([LIST_REQUEST, ...buildLog]);
  });

  it('takes the whole release where the store holds it, without a request', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const proof = getSpecValue(await installProofToolchain({ ...world, toolchain: specLockedRelease }));
    world.log.splice(0);

    const installed = getSpecValue(await installFormatToolchain({ ...world, toolchain: specLockedRelease }));

    expect(installed.toolchain).toEqual(proof.toolchain);
    expect(world.log).toEqual([]);
  });

  it('takes the build of the store where the lockfile locks no proof kit', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    getSpecValue(await installProofToolchain({ ...world, toolchain: specLockedRelease }));
    world.log.splice(0);

    const installed = getSpecValue(await installFormatToolchain({ ...world, toolchain: lockedBuild }));

    expect(installed.toolchain.folderPath).toBe(world.compilers.getFolderPath(lockedBuild));
    expect(world.log).toEqual([]);
  });
});

describe('installProofToolchain', () =>
{
  it('downloads both archives into one folder after one read of the list, the size of the proof kit named first', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    const releaseFolderPath = world.compilers.getFolderPath(specLockedRelease);
    const toolchain = {
      compiler: specLockedRelease.compiler,
      integrities: {
        compilerIntegrity: specLockedRelease.compilerIntegrity,
        buildIntegrity: specLockedRelease.buildIntegrity,
        proofKitIntegrity: specLockedRelease.proofKitIntegrity,
      },
      folderPath: releaseFolderPath,
    };

    const installed = await installProofToolchain({ ...world, toolchain: specLockedRelease });

    expect(installed).toEqual({
      success: true,
      value: { toolchain: toolchain, isBuildDownloaded: true, isProofKitDownloaded: true },
    });
    expect((await stat(join(releaseFolderPath, 'rattle'))).isFile()).toBe(true);
    expect((await stat(join(releaseFolderPath, 'prove'))).isDirectory()).toBe(true);
    expect(world.log).toEqual([LIST_REQUEST, ...buildLog, ...proofKitLog]);

    world.log.splice(0);
    const again = await installProofToolchain({ ...world, toolchain: specLockedRelease });

    expect(again).toEqual({
      success: true,
      value: { toolchain: toolchain, isBuildDownloaded: false, isProofKitDownloaded: false },
    });
    expect(world.log).toEqual([]);
  });

  it('downloads the proof kit alone when the store holds the build', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });
    await installBuildToolchain({ ...world, toolchain: specLockedRelease });
    world.log.splice(0);

    const installed = await installProofToolchain({ ...world, toolchain: specLockedRelease });

    expect(installed).toMatchObject({
      success: true,
      value: { isBuildDownloaded: false, isProofKitDownloaded: true },
    });
    expect(world.log).toEqual([LIST_REQUEST, ...proofKitLog]);
  });

  it('refuses a lock entry without a proof kit before any request', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });

    expect(getSpecError(await installProofToolchain({ ...world, toolchain: lockedBuild }))).toEqual({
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
      locked: { ...specLockedRelease, buildIntegrity: otherIntegrity },
      message:
        `rattlebell.lock locks the toolchain of ${COMPILER_TEXT} with the integrity ${otherIntegrity}, but the registry lists ${specLockedRelease.buildIntegrity}.`,
    },
    {
      title: 'compiler',
      locked: { ...specLockedRelease, compilerIntegrity: otherIntegrity },
      message:
        `rattlebell.lock locks the compiler ${COMPILER_TEXT} with the integrity ${otherIntegrity}, but the registry lists ${specLockedRelease.compilerIntegrity}.`,
    },
    {
      title: 'proof kit',
      locked: { ...specLockedRelease, proofKitIntegrity: otherIntegrity },
      message:
        `rattlebell.lock locks the proof kit of ${COMPILER_TEXT} with the integrity ${otherIntegrity}, but the registry lists ${specLockedRelease.proofKitIntegrity}.`,
    },
  ])('refuses a $title the registry lists with another integrity before any download', async (testCase) =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease] });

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

    expect(getSpecError(await installProofToolchain({ ...world, toolchain: specLockedRelease }))).toMatchObject({
      code: 'proof-kit-not-found',
      message: `rattlebell.lock locks the proof kit of ${COMPILER_TEXT}, but the registry lists none for it.`,
    });
    expect(world.log).toEqual([LIST_REQUEST]);
  });

  it('refuses a proof kit of other bytes, and keeps the build without a folder of the release', async () =>
  {
    const world = await setUpSpecWorld({ toolchains: [specListedRelease], proofKitBytes: specBuildBytes });

    const refused = await installProofToolchain({ ...world, toolchain: specLockedRelease });

    expect(getSpecError(refused).code).toBe('integrity-mismatch');
    expect(await world.compilers.has(specLockedRelease)).toBe(false);
    expect(await world.compilers.has(lockedBuild)).toBe(true);
  });
});
