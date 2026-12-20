import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { LockedToolchain, Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';

import { lockfileSchema } from '@rattlebell/contract/lockfile';
import { manifestSchema } from '@rattlebell/contract/manifest';
import { rattleRevisionSchema, toolchainTargetSchema } from '@rattlebell/contract/toolchains';
import { integritySchema, integrityToHexDigest } from '@rattlebell/contract/versions';

import { createToolchainStore } from '../lib/toolchain-store.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { findInstalledToolchainHome, matchLockedToolchain } from './rattle-home.ts';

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

describe('findInstalledToolchainHome', () =>
{
  it('answers not-pinned when the manifest pins no toolchain', async () =>
  {
    const toolchains = createToolchainStore(await createTemporaryFolder());

    const home = await findInstalledToolchainHome({
      manifest: buildSpecManifest(null),
      lockfile: buildSpecLockfile(LOCKED_TOOLCHAIN),
      toolchains: toolchains,
    });

    expect(home).toEqual({ kind: 'not-pinned' });
  });

  it('answers not-installed with the pinned revision when the store holds no folder of it', async () =>
  {
    const toolchains = createToolchainStore(await createTemporaryFolder());

    const home = await findInstalledToolchainHome({
      manifest: buildSpecManifest(PINNED_RATTLE),
      lockfile: buildSpecLockfile(LOCKED_TOOLCHAIN),
      toolchains: toolchains,
    });

    expect(home).toEqual({ kind: 'not-installed', rattle: PINNED_RATTLE });
  });

  it('answers not-installed when the store holds the pinned commit only under another integrity', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const toolchains = createToolchainStore(rootFolderPath);
    await mkdir(join(rootFolderPath, 'x86_64-linux', PINNED_RATTLE, integrityToHexDigest(OTHER_INTEGRITY)), {
      recursive: true,
    });

    const home = await findInstalledToolchainHome({
      manifest: buildSpecManifest(PINNED_RATTLE),
      lockfile: buildSpecLockfile(LOCKED_TOOLCHAIN),
      toolchains: toolchains,
    });

    expect(home).toEqual({ kind: 'not-installed', rattle: PINNED_RATTLE });
  });

  it('answers not-installed when the lockfile holds no toolchain entry', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const toolchains = createToolchainStore(rootFolderPath);
    await mkdir(toolchains.getFolderPath(LOCKED_TOOLCHAIN), { recursive: true });

    const home = await findInstalledToolchainHome({
      manifest: buildSpecManifest(PINNED_RATTLE),
      lockfile: buildSpecLockfile(null),
      toolchains: toolchains,
    });

    expect(home).toEqual({ kind: 'not-installed', rattle: PINNED_RATTLE });
  });

  it('answers the store folder of the locked integrity when the store holds it', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const toolchains = createToolchainStore(rootFolderPath);
    const folderPath = join(
      rootFolderPath,
      'x86_64-linux',
      PINNED_RATTLE,
      integrityToHexDigest(LOCKED_TOOLCHAIN.integrity),
    );
    await mkdir(folderPath, { recursive: true });

    const home = await findInstalledToolchainHome({
      manifest: buildSpecManifest(PINNED_RATTLE),
      lockfile: buildSpecLockfile(LOCKED_TOOLCHAIN),
      toolchains: toolchains,
    });

    expect(home).toEqual({ kind: 'store', rattleHome: folderPath });
  });
});
