import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';

import type { CommandContext } from '../command.ts';
import type { ProofKitFolders } from '../lib/toolchain-store.ts';

import { lockfileSchema } from '@rattlebell/contract/lockfile';

import { createProofKitFolders } from '../lib/toolchain-store.ts';
import { SPEC_CONTAINER_HOST, SPEC_SUPPORTED_HOST } from '../testing/command-context.ts';
import { buildSpecCrateManifest, SPEC_LOCKED_TOOLCHAIN, SPEC_RATTLE } from '../testing/project-crates.ts';
import { createSpecRattleTree } from '../testing/rattle-tree.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { findVerifiedBuildTree } from './rattle-tree.ts';

const pinnedManifest = buildSpecCrateManifest({ name: 'app', rattle: SPEC_RATTLE });
const unpinnedManifest = buildSpecCrateManifest({ name: 'app' });
const lockedLockfile: Lockfile = lockfileSchema.parse({
  formatVersion: 1,
  toolchain: SPEC_LOCKED_TOOLCHAIN,
  packages: {},
});

const findSpecTree = (params: {
  env: Record<string, string>;
  manifest?: Manifest;
  lockfile?: Lockfile;
  proofKits: ProofKitFolders;
  host?: CommandContext['host'];
}): ReturnType<typeof findVerifiedBuildTree> =>
{
  return findVerifiedBuildTree({
    env: params.env,
    cwd: '/nowhere/cwd',
    manifest: params.manifest ?? pinnedManifest,
    lockfile: params.lockfile ?? lockedLockfile,
    proofKits: params.proofKits,
    host: params.host ?? SPEC_SUPPORTED_HOST,
  });
};

describe('findVerifiedBuildTree', () =>
{
  it('answers the checkout of RATTLE_HOME that holds every path, on any host', async () =>
  {
    const checkoutFolderPath = await createTemporaryFolder();
    await createSpecRattleTree(checkoutFolderPath);

    const tree = await findSpecTree({
      env: { RATTLE_HOME: checkoutFolderPath },
      proofKits: createProofKitFolders('/nowhere/proof-kits'),
      host: SPEC_CONTAINER_HOST,
    });

    expect(tree).toEqual({ success: true, value: { kind: 'rattle-home', folderPath: checkoutFolderPath } });
  });

  it('names each missing path of a RATTLE_HOME checkout and asks for recorded results', async () =>
  {
    const checkoutFolderPath = await createTemporaryFolder();
    await writeFile(join(checkoutFolderPath, 'MODULE.bazel'), '');

    const tree = await findSpecTree({
      env: { RATTLE_HOME: checkoutFolderPath },
      proofKits: createProofKitFolders('/nowhere/proof-kits'),
    });

    expect(tree).toEqual({
      success: false,
      error: {
        code: 'rattle-tree-incomplete',
        message:
          `The Rattle tree ${checkoutFolderPath} lacks what a verified build needs: .bazelversion (a file), bazel/rules.bzl (a file), build/rattle (an executable file), build/checked (a folder).`,
        fix:
          `Build Rattle in the checkout ${checkoutFolderPath} and record its results with \`bazel build --define checked=record\` there, then run \`bell check\` again.`,
      },
    });
  });

  it('counts a compiler that is not executable as missing', async () =>
  {
    const checkoutFolderPath = await createTemporaryFolder();
    await createSpecRattleTree(checkoutFolderPath);
    await chmod(join(checkoutFolderPath, 'build', 'rattle'), 0o644);

    const tree = await findSpecTree({
      env: { RATTLE_HOME: checkoutFolderPath },
      proofKits: createProofKitFolders('/nowhere/proof-kits'),
    });

    expect(tree).toMatchObject({ success: false, error: { code: 'rattle-tree-incomplete' } });
    expect(tree.success ? '' : tree.error.message).toContain(': build/rattle (an executable file).');
  });

  it('answers the proof kit of the locked toolchain', async () =>
  {
    const proofKits = createProofKitFolders(await createTemporaryFolder());
    await createSpecRattleTree(proofKits.getFolderPath(SPEC_LOCKED_TOOLCHAIN));

    const tree = await findSpecTree({ env: {}, proofKits: proofKits });

    expect(tree).toEqual({
      success: true,
      value: { kind: 'in-store', folderPath: proofKits.getFolderPath(SPEC_LOCKED_TOOLCHAIN) },
    });
  });

  it('calls a proof kit that lacks a path damaged', async () =>
  {
    const proofKits = createProofKitFolders(await createTemporaryFolder());
    const folderPath = proofKits.getFolderPath(SPEC_LOCKED_TOOLCHAIN);
    await mkdir(folderPath, { recursive: true });

    const tree = await findSpecTree({ env: {}, proofKits: proofKits });

    expect(tree).toMatchObject({ success: false, error: { code: 'rattle-tree-incomplete' } });
    expect(tree.success ? '' : tree.error.fix).toContain(`The proof kit ${folderPath} is damaged.`);
  });

  it('answers proof-kit-not-installed with the folder it looked in and RATTLE_HOME as the way today', async () =>
  {
    const proofKits = createProofKitFolders(await createTemporaryFolder());

    const tree = await findSpecTree({ env: {}, proofKits: proofKits });

    expect(tree).toMatchObject({ success: false, error: { code: 'proof-kit-not-installed' } });
    expect(tree.success ? '' : tree.error.message).toContain(proofKits.getFolderPath(SPEC_LOCKED_TOOLCHAIN));
    expect(tree.success ? '' : tree.error.fix).toContain('RATTLE_HOME');
    expect(tree.success ? '' : tree.error.fix).toContain('bazel build --define checked=record');
  });

  it('answers host-unsupported for a tree of the store before any other fault', async () =>
  {
    const tree = await findSpecTree({
      env: {},
      manifest: unpinnedManifest,
      proofKits: createProofKitFolders(await createTemporaryFolder()),
      host: SPEC_CONTAINER_HOST,
    });

    expect(tree).toMatchObject({ success: false, error: { code: 'host-unsupported' } });
    expect(tree.success ? '' : tree.error.message).toContain('bell check');
  });

  it('answers toolchain-not-pinned with bell check when nothing is pinned', async () =>
  {
    const tree = await findSpecTree({
      env: {},
      manifest: unpinnedManifest,
      proofKits: createProofKitFolders(await createTemporaryFolder()),
    });

    expect(tree).toMatchObject({ success: false, error: { code: 'toolchain-not-pinned' } });
  });

  it('answers toolchain-not-installed with bell check when the lockfile locks no toolchain', async () =>
  {
    const tree = await findSpecTree({
      env: {},
      lockfile: lockfileSchema.parse({ formatVersion: 1, packages: {} }),
      proofKits: createProofKitFolders(await createTemporaryFolder()),
    });

    expect(tree).toMatchObject({
      success: false,
      error: { code: 'toolchain-not-installed', fix: 'Run `bell toolchain install`, then run `bell check` again.' },
    });
  });
});
