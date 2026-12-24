import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedToolchain, Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';

import type { ReportCommandEvent } from '../command.ts';
import type { StoreFolders } from '../lib/unpacked-archive-store.ts';
import type { CompilerRoute, VerifiedBuildCommandText } from './host.ts';
import type { RattleTreeFolderFound } from './rattle-home.ts';

import { stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
  PROOF_KIT_MODULE_LOCKFILE_PATH,
  PROOF_KIT_REPOSITORY_CACHE_PATH,
  PROOF_KIT_X86_MODEL_PATH,
} from '@rattlebell/archive/proof-kit-rules';
import { TOOLCHAIN_COMPILER_PATH } from '@rattlebell/archive/toolchain-rules';

import { isExecutableFile, loadFileTextIfPresent, loadRealPath } from '../lib/file-system.ts';
import { compilerCommands } from './host.ts';
import { findRattleTreeFolder, validateRattleTreeFolder } from './rattle-home.ts';

type RattleTreePathKind = 'file' | 'executable-file' | 'folder';

export type RattleTreePath = {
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

export const findMissingRattleTreePaths = async (folderPath: string): Promise<RattleTreePath[]> =>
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

// The folder a build in the tree names to Bazel as X86_MODEL, null where the module finds the model of x86 by itself:
// a checkout holds it beside the module, a proof kit carries it inside.
export const findTreeX86ModelPath = (tree: RattleTreeFolderFound): string | null =>
{
  switch (tree.kind)
  {
    case 'rattle-home':
      return null;
    case 'in-store':
      return join(tree.folderPath, PROOF_KIT_X86_MODEL_PATH);
  }
};

// What a Rattle tree carries of the downloads of Bazel; a null path means it carries the lockfile alone.
export type TreeDownloads = {
  moduleLockfileText: string;
  repositoryCachePath: string | null;
};

// Null for a lockfile that is missing or cannot be read, because a build does without it.
const loadModuleLockfileText = async (params: {
  path: string;
  commandText: VerifiedBuildCommandText;
  report: ReportCommandEvent;
}): Promise<string | null> =>
{
  const text = await loadFileTextIfPresent(params.path);

  if (!text.success)
  {
    params.report({
      kind: 'notice',
      text: `${text.error.message} ${params.commandText} goes on without that file.`,
    });

    return null;
  }

  return text.value;
};

export const loadTreeDownloads = async (params: {
  treeFolderPath: string;
  commandText: VerifiedBuildCommandText;
  report: ReportCommandEvent;
}): Promise<TreeDownloads | null> =>
{
  const repositoryCachePath = join(params.treeFolderPath, PROOF_KIT_REPOSITORY_CACHE_PATH);
  const offlineLockfileText = await loadModuleLockfileText({
    path: join(params.treeFolderPath, PROOF_KIT_MODULE_LOCKFILE_PATH),
    commandText: params.commandText,
    report: params.report,
  });

  if (offlineLockfileText !== null && await isRattleTreePathPresent(repositoryCachePath, 'folder'))
  {
    return { moduleLockfileText: offlineLockfileText, repositoryCachePath: repositoryCachePath };
  }

  const lockfileText = await loadModuleLockfileText({
    path: join(params.treeFolderPath, 'MODULE.bazel.lock'),
    commandText: params.commandText,
    report: params.report,
  });

  if (lockfileText === null)
  {
    return null;
  }

  return { moduleLockfileText: lockfileText, repositoryCachePath: null };
};

export type RattleTreeSourceFolder = {
  // Where the plan and the links inside the tree look for the folder.
  path: string;
  // Where the folder lies.
  sourcePath: string;
};

// A checkout of Rattle holds them beside its module: links inside the module lead into antt, and the module looks for
// the model of x86 there.
const checkoutSiblingFolderNames = ['antt', 'x86-model'];

// The folders a build in the tree reads. A proof kit holds all of it inside. The siblings of a checkout lie beside the
// real path of the tree, which RATTLE_HOME may name through a link.
export const loadRattleTreeFolders = async (
  tree: RattleTreeFolderFound,
): Promise<BellResult<RattleTreeSourceFolder[]>> =>
{
  const folders: RattleTreeSourceFolder[] = [{ path: tree.folderPath, sourcePath: tree.folderPath }];

  if (tree.kind === 'in-store')
  {
    return { success: true, value: folders };
  }

  const realTreePath = await loadRealPath(tree.folderPath);

  if (!realTreePath.success)
  {
    return realTreePath;
  }

  for (const folderName of checkoutSiblingFolderNames)
  {
    const sourcePath = join(dirname(realTreePath.value), folderName);

    if (await isRattleTreePathPresent(sourcePath, 'folder'))
    {
      folders.push({ path: join(dirname(tree.folderPath), folderName), sourcePath: sourcePath });
    }
  }

  return { success: true, value: folders };
};

const buildRattleTreeIncompleteFix = (tree: RattleTreeFolderFound, commandText: VerifiedBuildCommandText): string =>
{
  switch (tree.kind)
  {
    case 'rattle-home':
      return `Build Rattle in the checkout ${tree.folderPath} and record its results with \`bazel build --define checked=record\` there, then run \`${commandText}\` again.`;
    case 'in-store':
      return `The proof kit ${tree.folderPath} is damaged. Run \`bell toolchain install --proof-kit\`, which installs it again, or set RATTLE_HOME to ${
        compilerCommands[commandText].checkoutAdvice
      }, then run \`${commandText}\` again.`;
  }
};

export const buildRattleTreeIncompleteError = (params: {
  folderPath: string;
  // At least one.
  missingPaths: RattleTreePath[];
  fix: string;
}): BellError =>
{
  const missingPathsText = params.missingPaths.map((treePath) =>
  {
    return `${treePath.path} (${rattleTreePathKindLabels[treePath.kind]})`;
  }).join(', ');

  return {
    code: 'rattle-tree-incomplete',
    message: `The Rattle tree ${params.folderPath} lacks what a verified build needs: ${missingPathsText}.`,
    fix: params.fix,
  };
};

const findRattleTreeIncompleteError = async (
  tree: RattleTreeFolderFound,
  commandText: VerifiedBuildCommandText,
): Promise<BellError | null> =>
{
  const missingPaths = await findMissingRattleTreePaths(tree.folderPath);

  if (missingPaths.length === 0)
  {
    return null;
  }

  return buildRattleTreeIncompleteError({
    folderPath: tree.folderPath,
    missingPaths: missingPaths,
    fix: buildRattleTreeIncompleteFix(tree, commandText),
  });
};

const buildProofKitNotInstalledError = (params: {
  rattle: string;
  folderPath: string;
  commandText: VerifiedBuildCommandText;
}): BellError =>
{
  return {
    code: 'proof-kit-not-installed',
    message:
      `rattlebell.json pins the Rattle toolchain ${params.rattle}, but the store holds no proof kit for it at ${params.folderPath}.`,
    fix:
      `Run \`bell toolchain install --proof-kit\`, which installs the proof kit of the pinned toolchain, or set RATTLE_HOME to ${
        compilerCommands[params.commandText].checkoutAdvice
      }, then run \`${params.commandText}\` again.`,
  };
};

// The Rattle tree a verified build runs in: RATTLE_HOME when set, else the proof kit of the pinned toolchain on a machine
// that runs the Rattle compiler; either holds every path of RATTLE_TREE_VERIFIED_BUILD_PATHS.
export const findVerifiedBuildTree = async (params: {
  env: Record<string, string>;
  cwd: string;
  manifest: Manifest;
  lockfile: Lockfile;
  proofKits: StoreFolders<LockedToolchain>;
  route: CompilerRoute;
  commandText: VerifiedBuildCommandText;
  loadCpuInfoText: () => Promise<string | null>;
}): Promise<BellResult<RattleTreeFolderFound>> =>
{
  const treeFolder = await findRattleTreeFolder({
    env: params.env,
    cwd: params.cwd,
    manifest: params.manifest,
    lockfile: params.lockfile,
    folders: params.proofKits,
  });
  const tree = await validateRattleTreeFolder({
    treeFolder: treeFolder,
    route: params.route,
    commandText: params.commandText,
    loadCpuInfoText: params.loadCpuInfoText,
    buildNotInStoreError: (notInStore) =>
    {
      return buildProofKitNotInstalledError({
        rattle: notInStore.rattle,
        folderPath: notInStore.folderPath,
        commandText: params.commandText,
      });
    },
  });

  if (!tree.success)
  {
    return tree;
  }

  const incompleteError = await findRattleTreeIncompleteError(tree.value, params.commandText);

  if (incompleteError !== null)
  {
    return { success: false, error: incompleteError };
  }

  return tree;
};
