import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { LockedToolchain, Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';

import { lockfileSchema } from '@rattlebell/contract/lockfile';
import { manifestSchema } from '@rattlebell/contract/manifest';
import { rattleRevisionSchema, toolchainTargetSchema } from '@rattlebell/contract/toolchains';
import { integritySchema, integrityToHexDigest } from '@rattlebell/contract/versions';

import { createProofKitFolders, createToolchainStore } from '../lib/toolchain-store.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import {
  buildToolchainNotInstalledError,
  buildToolchainNotPinnedError,
  findRattleTreeFolder,
  matchLockedToolchain,
} from './rattle-home.ts';

const PINNED_RATTLE = rattleRevisionSchema.parse('a'.repeat(40));
const OTHER_RATTLE = rattleRevisionSchema.parse('b'.repeat(40));

const LOCKED_TOOLCHAIN: LockedToolchain = {
  rattle: PINNED_RATTLE,
  target: toolchainTargetSchema.parse('x86_64-linux'),
  integrity: integritySchema.parse('sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='),
};

const OTHER_INTEGRITY = integritySchema.parse(`sha256-${'A'.repeat(43)}=`);

const buildSpecManifest = (rattle: string | null): Manifest =>
{
  return manifestSchema.parse({
    name: 'app',
    version: '1.0.0',
    description: 'A crate of the spec.',
    license: 'MIT',
    dependencies: {},
    rattle: rattle,
  });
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
    expect(matchLockedToolchain(PINNED_RATTLE, undefined)).toEqual({ kind: 'not-locked' });
  });

  it('answers pin-differs when the entry locks another commit than the pin', () =>
  {
    expect(matchLockedToolchain(OTHER_RATTLE, LOCKED_TOOLCHAIN)).toEqual({
      kind: 'pin-differs',
      pin: OTHER_RATTLE,
      locked: LOCKED_TOOLCHAIN,
    });
  });

  it('takes the entry for a null pin', () =>
  {
    expect(matchLockedToolchain(null, LOCKED_TOOLCHAIN)).toEqual({ kind: 'locked', toolchain: LOCKED_TOOLCHAIN });
  });

  it('answers the entry when it locks the pinned commit', () =>
  {
    expect(matchLockedToolchain(PINNED_RATTLE, LOCKED_TOOLCHAIN)).toEqual({
      kind: 'locked',
      toolchain: LOCKED_TOOLCHAIN,
    });
  });
});

describe('findRattleTreeFolder', () =>
{
  it('answers the folder of RATTLE_HOME before any pin, and reads no store', async () =>
  {
    const folder = await findRattleTreeFolder({
      env: { RATTLE_HOME: '/checkout/rattle' },
      manifest: buildSpecManifest(PINNED_RATTLE),
      lockfile: buildSpecLockfile(LOCKED_TOOLCHAIN),
      folders: createToolchainStore('/nowhere/toolchains'),
    });

    expect(folder).toEqual({ kind: 'rattle-home', folderPath: '/checkout/rattle' });
  });

  it('counts an empty RATTLE_HOME as unset', async () =>
  {
    const folder = await findRattleTreeFolder({
      env: { RATTLE_HOME: '' },
      manifest: buildSpecManifest(null),
      lockfile: buildSpecLockfile(LOCKED_TOOLCHAIN),
      folders: createToolchainStore(await createTemporaryFolder()),
    });

    expect(folder).toEqual({ kind: 'not-pinned' });
  });

  it('answers not-pinned when the manifest pins no toolchain', async () =>
  {
    const folder = await findRattleTreeFolder({
      env: {},
      manifest: buildSpecManifest(null),
      lockfile: buildSpecLockfile(LOCKED_TOOLCHAIN),
      folders: createToolchainStore(await createTemporaryFolder()),
    });

    expect(folder).toEqual({ kind: 'not-pinned' });
  });

  it('answers not-in-store with the pinned revision and the folder it looked in when the store holds none', async () =>
  {
    const toolchains = createToolchainStore(await createTemporaryFolder());

    const folder = await findRattleTreeFolder({
      env: {},
      manifest: buildSpecManifest(PINNED_RATTLE),
      lockfile: buildSpecLockfile(LOCKED_TOOLCHAIN),
      folders: toolchains,
    });

    expect(folder).toEqual({
      kind: 'not-in-store',
      rattle: PINNED_RATTLE,
      folderPath: toolchains.getFolderPath(LOCKED_TOOLCHAIN),
    });
  });

  it('answers not-in-store when the store holds the pinned commit only under another integrity', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    await mkdir(join(rootFolderPath, 'x86_64-linux', PINNED_RATTLE, integrityToHexDigest(OTHER_INTEGRITY)), {
      recursive: true,
    });

    const folder = await findRattleTreeFolder({
      env: {},
      manifest: buildSpecManifest(PINNED_RATTLE),
      lockfile: buildSpecLockfile(LOCKED_TOOLCHAIN),
      folders: createToolchainStore(rootFolderPath),
    });

    expect(folder).toMatchObject({ kind: 'not-in-store', rattle: PINNED_RATTLE });
  });

  it.each<{ title: string; lockfile: Lockfile; }>([
    { title: 'holds no toolchain entry', lockfile: buildSpecLockfile(null) },
    {
      title: 'locks another commit than the pin',
      lockfile: buildSpecLockfile({ ...LOCKED_TOOLCHAIN, rattle: OTHER_RATTLE }),
    },
  ])('answers not-locked when the lockfile $title', async (testCase) =>
  {
    const toolchains = createToolchainStore(await createTemporaryFolder());
    await mkdir(toolchains.getFolderPath(LOCKED_TOOLCHAIN), { recursive: true });

    const folder = await findRattleTreeFolder({
      env: {},
      manifest: buildSpecManifest(PINNED_RATTLE),
      lockfile: testCase.lockfile,
      folders: toolchains,
    });

    expect(folder).toEqual({ kind: 'not-locked', rattle: PINNED_RATTLE });
  });

  it('answers the folder of the locked integrity in the folders given', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const folderPath = join(
      rootFolderPath,
      'x86_64-linux',
      PINNED_RATTLE,
      integrityToHexDigest(LOCKED_TOOLCHAIN.integrity),
    );
    await mkdir(folderPath, { recursive: true });

    const folder = await findRattleTreeFolder({
      env: {},
      manifest: buildSpecManifest(PINNED_RATTLE),
      lockfile: buildSpecLockfile(LOCKED_TOOLCHAIN),
      folders: createProofKitFolders(rootFolderPath),
    });

    expect(folder).toEqual({ kind: 'in-store', folderPath: folderPath });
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
    expect(buildToolchainNotInstalledError({ rattle: PINNED_RATTLE, commandText: 'bell check' })).toEqual({
      code: 'toolchain-not-installed',
      message:
        `rattlebell.json pins the Rattle toolchain ${PINNED_RATTLE}, which rattlebell.lock does not lock or the store does not hold under the locked integrity.`,
      fix: 'Run `bell toolchain install`, then run `bell check` again.',
    });
  });
});
