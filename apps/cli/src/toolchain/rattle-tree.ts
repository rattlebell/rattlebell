import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';

import type { CommandContext } from '../command.ts';
import type { ProofKitFolders } from '../lib/toolchain-store.ts';

import { stat } from 'node:fs/promises';
import { join } from 'node:path';

import { TOOLCHAIN_COMPILER_PATH } from '@rattlebell/archive/toolchain-rules';

import { isExecutableFile } from '../lib/file-system.ts';
import { findNativeHostFault } from './host.ts';
import {
  buildToolchainNotInstalledError,
  buildToolchainNotPinnedError,
  findRattleTreeFolder,
  rattleHomeCheckoutAdvice,
} from './rattle-home.ts';

type RattleTreePathKind = 'file' | 'executable-file' | 'folder';

type RattleTreePath = {
  // Relative to the folder of the tree.
  path: string;
  kind: RattleTreePathKind;
};

// What a verified build reads of a Rattle tree: the module and its rules, the compiler, and the results it recorded
// with `bazel build --define checked=record`, which the filegroup //:checked globs.
export const RATTLE_TREE_VERIFIED_BUILD_PATHS: RattleTreePath[] = [
  { path: 'MODULE.bazel', kind: 'file' },
  { path: '.bazelversion', kind: 'file' },
  { path: 'bazel/rules.bzl', kind: 'file' },
  { path: TOOLCHAIN_COMPILER_PATH, kind: 'executable-file' },
  { path: 'build/checked', kind: 'folder' },
];

export type VerifiedBuildTree = {
  kind: 'rattle-home' | 'in-store';
  folderPath: string;
};

const rattleTreePathKindLabels = {
  'file': 'a file',
  'executable-file': 'an executable file',
  'folder': 'a folder',
} as const satisfies Record<RattleTreePathKind, string>;

const isRattleTreePathPresent = async (absolutePath: string, kind: RattleTreePathKind): Promise<boolean> =>
{
  if (kind === 'executable-file')
  {
    return isExecutableFile(absolutePath);
  }

  try
  {
    const stats = await stat(absolutePath);

    return kind === 'folder' ? stats.isDirectory() : stats.isFile();
  }
  catch
  {
    return false;
  }
};

const findMissingRattleTreePaths = async (folderPath: string): Promise<RattleTreePath[]> =>
{
  const missingPaths: RattleTreePath[] = [];

  for (const treePath of RATTLE_TREE_VERIFIED_BUILD_PATHS)
  {
    if (!(await isRattleTreePathPresent(join(folderPath, treePath.path), treePath.kind)))
    {
      missingPaths.push(treePath);
    }
  }

  return missingPaths;
};

const buildRattleTreeIncompleteFix = (tree: VerifiedBuildTree): string =>
{
  switch (tree.kind)
  {
    case 'rattle-home':
      return `Build Rattle in the checkout ${tree.folderPath} and record its results with \`bazel build --define checked=record\` there, then run \`bell check\` again.`;
    case 'in-store':
      return `The proof kit ${tree.folderPath} is damaged. Remove the folder ${tree.folderPath} and install the proof kit again once the registry serves proof kits, or set RATTLE_HOME to ${
        rattleHomeCheckoutAdvice['bell check']
      }, then run \`bell check\` again.`;
  }
};

const findRattleTreeIncompleteError = async (tree: VerifiedBuildTree): Promise<BellError | null> =>
{
  const missingPaths = await findMissingRattleTreePaths(tree.folderPath);

  if (missingPaths.length === 0)
  {
    return null;
  }

  const missingPathsText = missingPaths.map((treePath) =>
  {
    return `${treePath.path} (${rattleTreePathKindLabels[treePath.kind]})`;
  }).join(', ');

  return {
    code: 'rattle-tree-incomplete',
    message: `The Rattle tree ${tree.folderPath} lacks what a verified build needs: ${missingPathsText}.`,
    fix: buildRattleTreeIncompleteFix(tree),
  };
};

const buildProofKitNotInstalledError = (params: {
  rattle: string;
  folderPath: string;
}): BellError =>
{
  return {
    code: 'proof-kit-not-installed',
    message:
      `rattlebell.json pins the Rattle toolchain ${params.rattle}, but the store holds no proof kit for it at ${params.folderPath}.`,
    fix: `The registry serves no proof kits yet, so bell installs none. Set RATTLE_HOME to ${
      rattleHomeCheckoutAdvice['bell check']
    }, then run \`bell check\` again.`,
  };
};

// The Rattle tree bell check builds in: RATTLE_HOME when set, else the proof kit of the pinned toolchain on a machine
// that runs the Rattle compiler; either holds every path of RATTLE_TREE_VERIFIED_BUILD_PATHS.
export const findVerifiedBuildTree = async (params: {
  env: Record<string, string>;
  manifest: Manifest;
  lockfile: Lockfile;
  proofKits: ProofKitFolders;
  host: CommandContext['host'];
}): Promise<BellResult<VerifiedBuildTree>> =>
{
  const treeFolder = await findRattleTreeFolder({
    env: params.env,
    manifest: params.manifest,
    lockfile: params.lockfile,
    folders: params.proofKits,
  });

  if (treeFolder.kind !== 'rattle-home')
  {
    const hostFault = findNativeHostFault({
      platform: params.host.platform,
      arch: params.host.arch,
      cpuInfoText: await params.host.loadCpuInfoText(),
      commandText: 'bell check',
    });

    if (hostFault !== null)
    {
      return { success: false, error: hostFault };
    }
  }

  switch (treeFolder.kind)
  {
    case 'not-pinned':
      return { success: false, error: buildToolchainNotPinnedError('bell check') };
    case 'not-locked':
      return {
        success: false,
        error: buildToolchainNotInstalledError({ rattle: treeFolder.rattle, commandText: 'bell check' }),
      };
    case 'not-in-store':
      return {
        success: false,
        error: buildProofKitNotInstalledError({ rattle: treeFolder.rattle, folderPath: treeFolder.folderPath }),
      };
    case 'rattle-home':
    case 'in-store':
    {
      const tree: VerifiedBuildTree = { kind: treeFolder.kind, folderPath: treeFolder.folderPath };
      const incompleteError = await findRattleTreeIncompleteError(tree);

      if (incompleteError !== null)
      {
        return { success: false, error: incompleteError };
      }

      return { success: true, value: tree };
    }
  }
};
