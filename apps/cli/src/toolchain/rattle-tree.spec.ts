import { chmod, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { ArchiveEntry } from '@rattlebell/archive/rules';
import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';

import type { CommandEvent } from '../command.ts';
import type { ProofKitStore } from '../lib/toolchain-store.ts';
import type { TreeDownloads } from '../resolve/workspace-plan.ts';

import { writeFolderFiles } from '@rattlebell/archive/archive.fixtures';
import { proofKitArchiveRules } from '@rattlebell/archive/proof-kit-rules';
import { TOOLCHAIN_COMPILER_PATH } from '@rattlebell/archive/toolchain-rules';
import { lockfileSchema } from '@rattlebell/contract/lockfile';

import { createProofKitStore } from '../lib/toolchain-store.ts';
import { SPEC_AVX2_CPU_INFO_TEXT, SPEC_NO_AVX2_CPU_INFO_TEXT } from '../testing/compiler-host.ts';
import { buildSpecCrateManifest, SPEC_LOCKED_TOOLCHAIN, SPEC_RATTLE } from '../testing/project-crates.ts';
import { createSpecRattleTree } from '../testing/rattle-tree.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import {
  findTreeX86ModelPath,
  findVerifiedBuildTree,
  loadRattleTreeFolders,
  loadTreeDownloads,
  RATTLE_TREE_VERIFIED_BUILD_PATHS,
} from './rattle-tree.ts';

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
  proofKits: ProofKitStore;
  cpuInfoText?: string;
}): ReturnType<typeof findVerifiedBuildTree> =>
{
  return findVerifiedBuildTree({
    env: params.env,
    cwd: '/nowhere/cwd',
    manifest: params.manifest ?? pinnedManifest,
    lockfile: params.lockfile ?? lockedLockfile,
    proofKits: params.proofKits,
    route: { kind: 'native' },
    commandText: 'bell check',
    loadCpuInfoText: () =>
    {
      return Promise.resolve(params.cpuInfoText ?? SPEC_AVX2_CPU_INFO_TEXT);
    },
  });
};

describe('findVerifiedBuildTree', () =>
{
  it('answers the checkout of RATTLE_HOME that holds every path, on a CPU without AVX2 too', async () =>
  {
    const checkoutFolderPath = await createTemporaryFolder();
    await createSpecRattleTree(checkoutFolderPath);

    const tree = await findSpecTree({
      env: { RATTLE_HOME: checkoutFolderPath },
      proofKits: createProofKitStore('/nowhere/proof-kits'),
      cpuInfoText: SPEC_NO_AVX2_CPU_INFO_TEXT,
    });

    expect(tree).toEqual({ success: true, value: { kind: 'rattle-home', folderPath: checkoutFolderPath } });
  });

  it('names each missing path of a RATTLE_HOME checkout and asks for recorded results', async () =>
  {
    const checkoutFolderPath = await createTemporaryFolder();
    await writeFile(join(checkoutFolderPath, 'MODULE.bazel'), '');

    const tree = await findSpecTree({
      env: { RATTLE_HOME: checkoutFolderPath },
      proofKits: createProofKitStore('/nowhere/proof-kits'),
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
      proofKits: createProofKitStore('/nowhere/proof-kits'),
    });

    expect(tree).toMatchObject({ success: false, error: { code: 'rattle-tree-incomplete' } });
    expect(tree.success ? '' : tree.error.message).toContain(': build/rattle (an executable file).');
  });

  it('answers the proof kit of the locked toolchain', async () =>
  {
    const proofKits = createProofKitStore(await createTemporaryFolder());
    await createSpecRattleTree(proofKits.getFolderPath(SPEC_LOCKED_TOOLCHAIN));

    const tree = await findSpecTree({ env: {}, proofKits: proofKits });

    expect(tree).toEqual({
      success: true,
      value: {
        kind: 'in-store',
        folderPath: proofKits.getFolderPath(SPEC_LOCKED_TOOLCHAIN),
        toolchain: SPEC_LOCKED_TOOLCHAIN,
      },
    });
  });

  it('calls a proof kit that lacks a path damaged, and names the install of the kit as its fix', async () =>
  {
    const proofKits = createProofKitStore(await createTemporaryFolder());
    const folderPath = proofKits.getFolderPath(SPEC_LOCKED_TOOLCHAIN);
    await createSpecRattleTree(folderPath);
    await rm(join(folderPath, 'build', 'checked'), { recursive: true });

    const tree = await findSpecTree({ env: {}, proofKits: proofKits });

    expect(tree).toEqual({
      success: false,
      error: {
        code: 'rattle-tree-incomplete',
        message: `The Rattle tree ${folderPath} lacks what a verified build needs: build/checked (a folder).`,
        fix:
          `The proof kit ${folderPath} is damaged. Run \`bell toolchain install --proof-kit\`, which installs it again, or set RATTLE_HOME to the folder rattle of a checkout of the Rattle repository in which Rattle was built and its results recorded with \`bazel build --define checked=record\`, then run \`bell check\` again.`,
      },
    });
  });

  it('answers proof-kit-not-installed with the folder it looked in, the install of the kit, and RATTLE_HOME', async () =>
  {
    const proofKits = createProofKitStore(await createTemporaryFolder());
    const folderPath = proofKits.getFolderPath(SPEC_LOCKED_TOOLCHAIN);

    const tree = await findSpecTree({ env: {}, proofKits: proofKits });

    expect(tree).toEqual({
      success: false,
      error: {
        code: 'proof-kit-not-installed',
        message:
          `rattlebell.json pins the Rattle toolchain ${SPEC_RATTLE}, but the store holds no proof kit for it at ${folderPath}.`,
        fix:
          'Run `bell toolchain install --proof-kit`, which installs the proof kit of the pinned toolchain, or set RATTLE_HOME to the folder rattle of a checkout of the Rattle repository in which Rattle was built and its results recorded with `bazel build --define checked=record`, then run `bell check` again.',
      },
    });
  });

  it('answers host-unsupported for a tree of the store before any other fault', async () =>
  {
    const tree = await findSpecTree({
      env: {},
      manifest: unpinnedManifest,
      proofKits: createProofKitStore(await createTemporaryFolder()),
      cpuInfoText: SPEC_NO_AVX2_CPU_INFO_TEXT,
    });

    expect(tree).toMatchObject({ success: false, error: { code: 'host-unsupported' } });
    expect(tree.success ? '' : tree.error.message).toContain('bell check');
  });

  it('answers toolchain-not-pinned with bell check when nothing is pinned', async () =>
  {
    const tree = await findSpecTree({
      env: {},
      manifest: unpinnedManifest,
      proofKits: createProofKitStore(await createTemporaryFolder()),
    });

    expect(tree).toMatchObject({ success: false, error: { code: 'toolchain-not-pinned' } });
  });

  it('answers toolchain-not-installed with bell check when the lockfile locks no toolchain', async () =>
  {
    const tree = await findSpecTree({
      env: {},
      lockfile: lockfileSchema.parse({ formatVersion: 1, packages: {} }),
      proofKits: createProofKitStore(await createTemporaryFolder()),
    });

    expect(tree).toMatchObject({
      success: false,
      error: { code: 'toolchain-not-installed', fix: 'Run `bell toolchain install`, then run `bell check` again.' },
    });
  });
});

describe('RATTLE_TREE_VERIFIED_BUILD_PATHS', () =>
{
  const kitTreePaths = RATTLE_TREE_VERIFIED_BUILD_PATHS.filter((treePath) => treePath.path !== TOOLCHAIN_COMPILER_PATH);

  it.each(kitTreePaths)('lets a proof kit archive hold $path, which a verified build needs', (treePath) =>
  {
    const entry: ArchiveEntry = {
      path: treePath.kind === 'folder' ? `${treePath.path}/` : treePath.path,
      kind: treePath.kind === 'folder' ? 'directory' : 'file',
      sizeBytes: 0,
      isExecutable: treePath.kind === 'executable-file',
    };

    expect(proofKitArchiveRules.findEntryFault(entry)).toBeNull();
  });

  it('holds the compiler, which the proof kit archive refuses and the install takes from the toolchain', () =>
  {
    const entry: ArchiveEntry = { path: TOOLCHAIN_COMPILER_PATH, kind: 'file', sizeBytes: 0, isExecutable: true };

    expect(RATTLE_TREE_VERIFIED_BUILD_PATHS.map((treePath) => treePath.path)).toContain(TOOLCHAIN_COMPILER_PATH);
    expect(proofKitArchiveRules.findEntryFault(entry)).not.toBeNull();
  });
});

describe('findTreeX86ModelPath', () =>
{
  it('answers the folder x86-model inside a proof kit of the store', () =>
  {
    const modelPath = findTreeX86ModelPath({
      kind: 'in-store',
      folderPath: '/store/proof-kits/kit',
      toolchain: SPEC_LOCKED_TOOLCHAIN,
    });

    expect(modelPath).toBe('/store/proof-kits/kit/x86-model');
  });

  it('answers nothing for a checkout, whose module finds the model beside itself', () =>
  {
    expect(findTreeX86ModelPath({ kind: 'rattle-home', folderPath: '/home/dev/rattle/rattle' })).toBeNull();
  });
});

describe('loadTreeDownloads', () =>
{
  const loadSpecTreeDownloads = async (
    treePath: string,
  ): Promise<{ downloads: TreeDownloads | null; events: CommandEvent[]; }> =>
  {
    const events: CommandEvent[] = [];
    const downloads = await loadTreeDownloads({
      treeFolderPath: treePath,
      commandText: 'bell check',
      report: (event) =>
      {
        events.push(event);
      },
    });

    return { downloads: downloads, events: events };
  };

  const buildSpecUnreadableNotice = (path: string): CommandEvent =>
  {
    return {
      kind: 'notice',
      text: `rattlebell could not read ${path}: the file system answered EISDIR. bell check goes on without that file.`,
    };
  };

  it('answers the lockfile and the repository cache of offline/ for a tree with both', async () =>
  {
    const treePath = await createTemporaryFolder();
    await writeFolderFiles(treePath, {
      'MODULE.bazel.lock': 'own',
      'offline/MODULE.bazel.lock': 'offline',
      'offline/repository-cache/entry': '',
    });

    expect(await loadSpecTreeDownloads(treePath)).toEqual({
      downloads: {
        moduleLockfileText: 'offline',
        repositoryCachePath: join(treePath, 'offline', 'repository-cache'),
      },
      events: [],
    });
  });

  // An entry below the path of a lockfile makes it a folder, which cannot be read as a file.
  it.each<{ title: string; files: Record<string, string>; unreadablePaths: string[]; }>([
    { title: 'without offline/', files: {}, unreadablePaths: [] },
    {
      title: 'without the repository cache',
      files: { 'offline/MODULE.bazel.lock': 'offline' },
      unreadablePaths: [],
    },
    {
      title: 'with a file in place of the repository cache',
      files: { 'offline/MODULE.bazel.lock': 'offline', 'offline/repository-cache': '' },
      unreadablePaths: [],
    },
    {
      title: 'without the lockfile of offline/',
      files: { 'offline/repository-cache/entry': '' },
      unreadablePaths: [],
    },
    {
      title: 'with a lockfile of offline/ it cannot read',
      files: { 'offline/repository-cache/entry': '', 'offline/MODULE.bazel.lock/entry': '' },
      unreadablePaths: ['offline/MODULE.bazel.lock'],
    },
  ])('answers its own lockfile for a tree $title', async (testCase) =>
  {
    const treePath = await createTemporaryFolder();
    await writeFolderFiles(treePath, { ...testCase.files, 'MODULE.bazel.lock': 'own' });

    expect(await loadSpecTreeDownloads(treePath)).toEqual({
      downloads: { moduleLockfileText: 'own', repositoryCachePath: null },
      events: testCase.unreadablePaths.map((path) => buildSpecUnreadableNotice(join(treePath, path))),
    });
  });

  it.each<{ title: string; files: Record<string, string>; unreadablePaths: string[]; }>([
    { title: 'without a lockfile', files: {}, unreadablePaths: [] },
    {
      title: 'whose lockfile it cannot read',
      files: { 'MODULE.bazel.lock/entry': '' },
      unreadablePaths: ['MODULE.bazel.lock'],
    },
    {
      title: 'with two lockfiles it cannot read',
      files: { 'offline/MODULE.bazel.lock/entry': '', 'MODULE.bazel.lock/entry': '' },
      unreadablePaths: ['offline/MODULE.bazel.lock', 'MODULE.bazel.lock'],
    },
  ])('answers null for a tree $title', async (testCase) =>
  {
    const treePath = await createTemporaryFolder();
    await writeFolderFiles(treePath, testCase.files);

    expect(await loadSpecTreeDownloads(treePath)).toEqual({
      downloads: null,
      events: testCase.unreadablePaths.map((path) => buildSpecUnreadableNotice(join(treePath, path))),
    });
  });
});

describe('loadRattleTreeFolders', () =>
{
  // Creates the folders of a checkout and answers its real path.
  const createSpecCheckout = async (folderNames: string[]): Promise<string> =>
  {
    const checkoutPath = await realpath(await createTemporaryFolder());

    for (const folderName of folderNames)
    {
      await mkdir(join(checkoutPath, folderName));
    }

    return checkoutPath;
  };

  it('answers a tree of the store alone, whatever lies beside it', async () =>
  {
    const storePath = await createSpecCheckout(['kit', 'antt', 'x86-model']);
    const treePath = join(storePath, 'kit');

    const folders = await loadRattleTreeFolders({
      kind: 'in-store',
      folderPath: treePath,
      toolchain: SPEC_LOCKED_TOOLCHAIN,
    });

    expect(folders).toEqual({
      success: true,
      value: [{ path: treePath, sourcePath: treePath }],
    });
  });

  it('answers a checkout with the folders antt and x86-model beside it', async () =>
  {
    const checkoutPath = await createSpecCheckout(['rattle', 'antt', 'x86-model', 'docs']);
    const treePath = join(checkoutPath, 'rattle');

    expect(await loadRattleTreeFolders({ kind: 'rattle-home', folderPath: treePath })).toEqual({
      success: true,
      value: [
        { path: treePath, sourcePath: treePath },
        { path: join(checkoutPath, 'antt'), sourcePath: join(checkoutPath, 'antt') },
        { path: join(checkoutPath, 'x86-model'), sourcePath: join(checkoutPath, 'x86-model') },
      ],
    });
  });

  it('answers a checkout with nothing beside it alone', async () =>
  {
    const treePath = join(await createSpecCheckout(['rattle']), 'rattle');

    expect(await loadRattleTreeFolders({ kind: 'rattle-home', folderPath: treePath })).toEqual({
      success: true,
      value: [{ path: treePath, sourcePath: treePath }],
    });
  });

  it('takes the folders beside the real path of a linked checkout and names them beside the link', async () =>
  {
    const checkoutPath = await createSpecCheckout(['rattle', 'antt', 'x86-model']);
    const linkFolderPath = await createTemporaryFolder();
    const linkPath = join(linkFolderPath, 'rattle-link');
    await symlink(join(checkoutPath, 'rattle'), linkPath);

    const folders = await loadRattleTreeFolders({ kind: 'rattle-home', folderPath: linkPath });

    expect(folders).toEqual({
      success: true,
      value: [
        { path: linkPath, sourcePath: linkPath },
        { path: join(linkFolderPath, 'antt'), sourcePath: join(checkoutPath, 'antt') },
        { path: join(linkFolderPath, 'x86-model'), sourcePath: join(checkoutPath, 'x86-model') },
      ],
    });
  });
});
