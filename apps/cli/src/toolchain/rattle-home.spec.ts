import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { BellError } from '@rattlebell/contract/errors';
import type { LockedToolchain, Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';

import type { CompilerRoute } from './host.ts';
import type { RattleTreeFolder } from './rattle-home.ts';

import { lockfileSchema } from '@rattlebell/contract/lockfile';
import { rattleRevisionSchema } from '@rattlebell/contract/toolchains';
import { integritySchema, integrityToHexDigest } from '@rattlebell/contract/versions';

import { createProofKitStore, createToolchainStore } from '../lib/toolchain-store.ts';
import { SPEC_AVX2_CPU_INFO_TEXT, SPEC_NO_AVX2_CPU_INFO_TEXT } from '../testing/compiler-host.ts';
import { buildSpecCrateManifest, SPEC_LOCKED_TOOLCHAIN, SPEC_RATTLE } from '../testing/project-crates.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { findAvx2Fault } from './host.ts';
import {
  buildToolchainNotInstalledError,
  buildToolchainNotPinnedError,
  findRattleTreeFolder,
  matchLockedToolchain,
  validateRattleTreeFolder,
} from './rattle-home.ts';

const OTHER_RATTLE = rattleRevisionSchema.parse('b'.repeat(40));

const OTHER_INTEGRITY = integritySchema.parse(`sha256-${'B'.repeat(43)}=`);

// The folder of bell, against which findRattleTreeFolder resolves a relative folder.
const SPEC_CWD = '/work/app';

const buildSpecManifest = (rattle: string | null): Manifest =>
{
  return buildSpecCrateManifest({ name: 'app', rattle: rattle });
};

const buildSpecLockfile = (toolchain: LockedToolchain | null): Lockfile =>
{
  if (toolchain === null)
  {
    return lockfileSchema.parse({ formatVersion: 1, packages: {} });
  }

  return lockfileSchema.parse({ formatVersion: 1, toolchain: toolchain, packages: {} });
};

describe('matchLockedToolchain', () =>
{
  it('answers not-locked when the lockfile holds no toolchain entry', () =>
  {
    expect(matchLockedToolchain(SPEC_RATTLE, undefined)).toEqual({ kind: 'not-locked' });
  });

  it('answers pin-differs when the entry locks another commit than the pin', () =>
  {
    expect(matchLockedToolchain(OTHER_RATTLE, SPEC_LOCKED_TOOLCHAIN)).toEqual({
      kind: 'pin-differs',
      pin: OTHER_RATTLE,
      locked: SPEC_LOCKED_TOOLCHAIN,
    });
  });

  it('takes the entry for a null pin', () =>
  {
    expect(matchLockedToolchain(null, SPEC_LOCKED_TOOLCHAIN)).toEqual({
      kind: 'locked',
      toolchain: SPEC_LOCKED_TOOLCHAIN,
    });
  });

  it('answers the entry when it locks the pinned commit', () =>
  {
    expect(matchLockedToolchain(SPEC_RATTLE, SPEC_LOCKED_TOOLCHAIN)).toEqual({
      kind: 'locked',
      toolchain: SPEC_LOCKED_TOOLCHAIN,
    });
  });
});

describe('findRattleTreeFolder', () =>
{
  it('answers the folder of RATTLE_HOME before any pin, and reads no store', async () =>
  {
    const folder = await findRattleTreeFolder({
      env: { RATTLE_HOME: '/checkout/rattle' },
      cwd: SPEC_CWD,
      manifest: buildSpecManifest(SPEC_RATTLE),
      lockfile: buildSpecLockfile(SPEC_LOCKED_TOOLCHAIN),
      folders: createToolchainStore('/nowhere/toolchains'),
    });

    expect(folder).toEqual({ kind: 'rattle-home', folderPath: '/checkout/rattle' });
  });

  it('resolves a relative RATTLE_HOME against cwd', async () =>
  {
    const folder = await findRattleTreeFolder({
      env: { RATTLE_HOME: '../checkout/rattle' },
      cwd: SPEC_CWD,
      manifest: buildSpecManifest(SPEC_RATTLE),
      lockfile: buildSpecLockfile(SPEC_LOCKED_TOOLCHAIN),
      folders: createToolchainStore('/nowhere/toolchains'),
    });

    expect(folder).toEqual({ kind: 'rattle-home', folderPath: '/work/checkout/rattle' });
  });

  it('resolves the folder of a store with a relative root against cwd', async () =>
  {
    const toolchains = createToolchainStore('relative/toolchains');

    const folder = await findRattleTreeFolder({
      env: {},
      cwd: SPEC_CWD,
      manifest: buildSpecManifest(SPEC_RATTLE),
      lockfile: buildSpecLockfile(SPEC_LOCKED_TOOLCHAIN),
      folders: toolchains,
    });

    expect(folder).toEqual({
      kind: 'not-in-store',
      rattle: SPEC_RATTLE,
      folderPath: join(SPEC_CWD, toolchains.getFolderPath(SPEC_LOCKED_TOOLCHAIN)),
    });
  });

  it('counts an empty RATTLE_HOME as unset', async () =>
  {
    const folder = await findRattleTreeFolder({
      env: { RATTLE_HOME: '' },
      cwd: SPEC_CWD,
      manifest: buildSpecManifest(null),
      lockfile: buildSpecLockfile(SPEC_LOCKED_TOOLCHAIN),
      folders: createToolchainStore(await createTemporaryFolder()),
    });

    expect(folder).toEqual({ kind: 'not-pinned' });
  });

  it('answers not-pinned when the manifest pins no toolchain', async () =>
  {
    const folder = await findRattleTreeFolder({
      env: {},
      cwd: SPEC_CWD,
      manifest: buildSpecManifest(null),
      lockfile: buildSpecLockfile(SPEC_LOCKED_TOOLCHAIN),
      folders: createToolchainStore(await createTemporaryFolder()),
    });

    expect(folder).toEqual({ kind: 'not-pinned' });
  });

  it('answers not-in-store with the pinned revision and the folder it looked in when the store holds none', async () =>
  {
    const toolchains = createToolchainStore(await createTemporaryFolder());

    const folder = await findRattleTreeFolder({
      env: {},
      cwd: SPEC_CWD,
      manifest: buildSpecManifest(SPEC_RATTLE),
      lockfile: buildSpecLockfile(SPEC_LOCKED_TOOLCHAIN),
      folders: toolchains,
    });

    expect(folder).toEqual({
      kind: 'not-in-store',
      rattle: SPEC_RATTLE,
      folderPath: toolchains.getFolderPath(SPEC_LOCKED_TOOLCHAIN),
    });
  });

  it('answers not-in-store when the store holds the pinned commit only under another integrity', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    await mkdir(join(rootFolderPath, 'x86_64-linux', SPEC_RATTLE, integrityToHexDigest(OTHER_INTEGRITY)), {
      recursive: true,
    });

    const folder = await findRattleTreeFolder({
      env: {},
      cwd: SPEC_CWD,
      manifest: buildSpecManifest(SPEC_RATTLE),
      lockfile: buildSpecLockfile(SPEC_LOCKED_TOOLCHAIN),
      folders: createToolchainStore(rootFolderPath),
    });

    expect(folder).toMatchObject({ kind: 'not-in-store', rattle: SPEC_RATTLE });
  });

  it.each<{ title: string; lockfile: Lockfile; }>([
    { title: 'holds no toolchain entry', lockfile: buildSpecLockfile(null) },
    {
      title: 'locks another commit than the pin',
      lockfile: buildSpecLockfile({ ...SPEC_LOCKED_TOOLCHAIN, rattle: OTHER_RATTLE }),
    },
  ])('answers not-locked when the lockfile $title', async (testCase) =>
  {
    const toolchains = createToolchainStore(await createTemporaryFolder());
    await mkdir(toolchains.getFolderPath(SPEC_LOCKED_TOOLCHAIN), { recursive: true });

    const folder = await findRattleTreeFolder({
      env: {},
      cwd: SPEC_CWD,
      manifest: buildSpecManifest(SPEC_RATTLE),
      lockfile: testCase.lockfile,
      folders: toolchains,
    });

    expect(folder).toEqual({ kind: 'not-locked', rattle: SPEC_RATTLE });
  });

  it('answers the folder of the locked integrity in the folders given', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const folderPath = join(
      rootFolderPath,
      'x86_64-linux',
      SPEC_RATTLE,
      integrityToHexDigest(SPEC_LOCKED_TOOLCHAIN.integrity),
    );
    await mkdir(folderPath, { recursive: true });

    const folder = await findRattleTreeFolder({
      env: {},
      cwd: SPEC_CWD,
      manifest: buildSpecManifest(SPEC_RATTLE),
      lockfile: buildSpecLockfile(SPEC_LOCKED_TOOLCHAIN),
      folders: createProofKitStore(rootFolderPath),
    });

    expect(folder).toEqual({ kind: 'in-store', folderPath: folderPath, toolchain: SPEC_LOCKED_TOOLCHAIN });
  });
});

describe('buildToolchainNotPinnedError', () =>
{
  it('names the checkout RATTLE_HOME takes for bell build', () =>
  {
    expect(buildToolchainNotPinnedError('bell build')).toEqual({
      code: 'toolchain-not-pinned',
      message: 'RATTLE_HOME is not set, and rattlebell.json pins no Rattle toolchain.',
      fix:
        'Run `bell toolchain install`, which installs the newest verified toolchain and pins it, or set RATTLE_HOME to the folder rattle of a checkout of the Rattle repository in which the compiler was built.',
    });
  });

  it('names a checkout with recorded results for bell check', () =>
  {
    expect(buildToolchainNotPinnedError('bell check').fix).toContain('bazel build --define checked=record');
  });
});

describe('buildToolchainNotInstalledError', () =>
{
  it('names the pin and the command to run again', () =>
  {
    expect(buildToolchainNotInstalledError({ rattle: SPEC_RATTLE, commandText: 'bell check' })).toEqual({
      code: 'toolchain-not-installed',
      message:
        `rattlebell.json pins the Rattle toolchain ${SPEC_RATTLE}, which rattlebell.lock does not lock or the store does not hold under the locked integrity.`,
      fix: 'Run `bell toolchain install`, then run `bell check` again.',
    });
  });
});

describe('validateRattleTreeFolder', () =>
{
  const nativeRoute: CompilerRoute = { kind: 'native' };
  const containerRoute: CompilerRoute = { kind: 'container', user: { userId: 501, groupId: 20 } };

  const avx2FaultResult = { success: false, error: findAvx2Fault(SPEC_NO_AVX2_CPU_INFO_TEXT, 'bell check') };

  const buildSpecNotInStoreError = (folderPath: string): BellError =>
  {
    return { code: 'proof-kit-not-installed', message: `No proof kit at ${folderPath}.`, fix: 'Install one.' };
  };

  const rattleHomeFolder: RattleTreeFolder = { kind: 'rattle-home', folderPath: '/checkout/rattle' };
  const inStoreFolder: RattleTreeFolder = {
    kind: 'in-store',
    folderPath: '/store/rattle',
    toolchain: SPEC_LOCKED_TOOLCHAIN,
  };
  const notPinnedFolder: RattleTreeFolder = { kind: 'not-pinned' };

  it.each<{
    title: string;
    treeFolder: RattleTreeFolder;
    route: CompilerRoute;
    cpuInfoText: string;
    expected: unknown;
  }>([
    {
      title: 'answers a tree of RATTLE_HOME on a native route without AVX2',
      treeFolder: rattleHomeFolder,
      route: nativeRoute,
      cpuInfoText: SPEC_NO_AVX2_CPU_INFO_TEXT,
      expected: { success: true, value: rattleHomeFolder },
    },
    {
      title: 'answers a tree of the store on a native route with AVX2',
      treeFolder: inStoreFolder,
      route: nativeRoute,
      cpuInfoText: SPEC_AVX2_CPU_INFO_TEXT,
      expected: { success: true, value: inStoreFolder },
    },
    {
      title: 'answers a tree of the store on a container route, whatever the CPU of the host',
      treeFolder: inStoreFolder,
      route: containerRoute,
      cpuInfoText: SPEC_NO_AVX2_CPU_INFO_TEXT,
      expected: { success: true, value: inStoreFolder },
    },
    {
      title: 'answers the AVX2 fault for a tree of the store on a native route',
      treeFolder: inStoreFolder,
      route: nativeRoute,
      cpuInfoText: SPEC_NO_AVX2_CPU_INFO_TEXT,
      expected: avx2FaultResult,
    },
    {
      title: 'answers the AVX2 fault before a missing pin',
      treeFolder: notPinnedFolder,
      route: nativeRoute,
      cpuInfoText: SPEC_NO_AVX2_CPU_INFO_TEXT,
      expected: avx2FaultResult,
    },
    {
      title: 'answers toolchain-not-pinned for the command',
      treeFolder: notPinnedFolder,
      route: containerRoute,
      cpuInfoText: SPEC_NO_AVX2_CPU_INFO_TEXT,
      expected: { success: false, error: buildToolchainNotPinnedError('bell check') },
    },
    {
      title: 'answers toolchain-not-installed for a pin the lockfile does not lock',
      treeFolder: { kind: 'not-locked', rattle: SPEC_RATTLE },
      route: nativeRoute,
      cpuInfoText: SPEC_AVX2_CPU_INFO_TEXT,
      expected: {
        success: false,
        error: buildToolchainNotInstalledError({ rattle: SPEC_RATTLE, commandText: 'bell check' }),
      },
    },
    {
      title: 'answers the error of the command for a tree the store does not hold',
      treeFolder: { kind: 'not-in-store', rattle: SPEC_RATTLE, folderPath: '/store/missing' },
      route: nativeRoute,
      cpuInfoText: SPEC_AVX2_CPU_INFO_TEXT,
      expected: { success: false, error: buildSpecNotInStoreError('/store/missing') },
    },
  ])('$title', async (testCase) =>
  {
    const tree = await validateRattleTreeFolder({
      treeFolder: testCase.treeFolder,
      route: testCase.route,
      commandText: 'bell check',
      loadCpuInfoText: () =>
      {
        return Promise.resolve(testCase.cpuInfoText);
      },
      buildNotInStoreError: (notInStore) =>
      {
        return buildSpecNotInStoreError(notInStore.folderPath);
      },
    });

    expect(tree).toEqual(testCase.expected);
  });
});
