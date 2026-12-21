import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedToolchain } from '@rattlebell/contract/lockfile';
import type { IndexProofKit, IndexToolchain } from '@rattlebell/contract/toolchains';
import type { Integrity } from '@rattlebell/contract/versions';

import type { CommandContext } from '../command.ts';
import type { ProofKitStore } from '../lib/toolchain-store.ts';
import type { StoreFolders } from '../lib/unpacked-archive-store.ts';
import type { ProofKitState } from '../resolve/proof-kit-state.ts';

import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { proofKitArchiveRules } from '@rattlebell/archive/proof-kit-rules';
import { TOOLCHAIN_COMPILER_PATH } from '@rattlebell/archive/toolchain-rules';

import { attemptFileSystemCall, linkFileOrCopy } from '../lib/file-system.ts';
import { toArchiveStream } from '../lib/registry.ts';
import { findProofKitState } from '../resolve/proof-kit-state.ts';
import { rattleHomeCheckoutAdvice } from './rattle-home.ts';
import { buildRattleTreeIncompleteError, findMissingRattleTreePaths } from './rattle-tree.ts';

type ProofKitInstallPlanFound = {
  kind: 'found';
  integrity: Integrity;
};

type ProofKitInstallPlanReplace = {
  kind: 'replace';
  proofKit: IndexProofKit;
};

// What the install does with the proof kit of a toolchain, decided before the toolchain is installed.
export type ProofKitInstallPlan = ProofKitInstallPlanFound | ProofKitInstallPlanReplace;

export type ProofKitInstallResult = {
  integrity: Integrity;
  // false when the store held the kit already.
  installed: boolean;
};

const buildProofKitNotListedError = (toolchain: LockedToolchain): BellError =>
{
  return {
    code: 'proof-kit-not-found',
    message:
      `The registry has built no proof kit for the toolchain of Rattle ${toolchain.rattle} for ${toolchain.target} yet.`,
    fix: `Run the command again once \`bell toolchain ls\` shows a kit for it, or set RATTLE_HOME to ${
      rattleHomeCheckoutAdvice['bell check']
    }.`,
  };
};

type ProofKitStoreView = StoreFolders<LockedToolchain> & Pick<ProofKitStore, 'loadIntegrity'>;

export const loadProofKitState = async (params: {
  proofKits: ProofKitStoreView;
  toolchain: LockedToolchain;
  // null when the registry lists no proof kit for the toolchain.
  listedIntegrity: Integrity | null;
}): Promise<BellResult<ProofKitState>> =>
{
  if (!(await params.proofKits.has(params.toolchain)))
  {
    return {
      success: true,
      value: findProofKitState({ listedIntegrity: params.listedIntegrity, standing: null }),
    };
  }

  const recordedIntegrity = await params.proofKits.loadIntegrity(params.toolchain);

  if (!recordedIntegrity.success)
  {
    return recordedIntegrity;
  }

  const missingPaths = await findMissingRattleTreePaths(params.proofKits.getFolderPath(params.toolchain));
  const state = findProofKitState({
    listedIntegrity: params.listedIntegrity,
    standing: {
      recordedIntegrity: recordedIntegrity.value,
      isComplete: missingPaths.length === 0,
    },
  });

  return { success: true, value: state };
};

// Reads the index answer and the store, writes nothing.
export const planProofKitInstall = async (params: {
  proofKits: ProofKitStoreView;
  toolchain: LockedToolchain;
  indexToolchain: IndexToolchain;
}): Promise<BellResult<ProofKitInstallPlan>> =>
{
  const proofKit = params.indexToolchain.proofKit ?? null;

  if (proofKit === null)
  {
    return { success: false, error: buildProofKitNotListedError(params.toolchain) };
  }

  const state = await loadProofKitState({
    proofKits: params.proofKits,
    toolchain: params.toolchain,
    listedIntegrity: proofKit.integrity,
  });

  if (!state.success)
  {
    return state;
  }

  switch (state.value)
  {
    case 'none':
    case 'unlisted':
      return { success: false, error: buildProofKitNotListedError(params.toolchain) };
    case 'installed':
      return { success: true, value: { kind: 'found', integrity: proofKit.integrity } };
    case 'not-installed':
    case 'outdated':
    case 'incomplete':
      return { success: true, value: { kind: 'replace', proofKit: proofKit } };
  }
};

// Puts the compiler of the installed toolchain into the unpacked kit, since the kit never carries one, and refuses a
// tree that still lacks a path a verified build needs.
const prepareProofKitTree = async (params: {
  compilerPath: string;
  treeFolderPath: string;
  // The folder the kit takes in the store, which the refusal names.
  kitFolderPath: string;
}): Promise<BellResult<null>> =>
{
  const compilerTargetPath = join(params.treeFolderPath, TOOLCHAIN_COMPILER_PATH);
  const compilerFolderPath = dirname(compilerTargetPath);
  const createdFolder = await attemptFileSystemCall({
    action: 'create the folder',
    path: compilerFolderPath,
    call: () => mkdir(compilerFolderPath, { recursive: true }),
  });

  if (!createdFolder.success)
  {
    return createdFolder;
  }

  const linked = await linkFileOrCopy({ sourcePath: params.compilerPath, targetPath: compilerTargetPath });

  if (!linked.success)
  {
    return linked;
  }

  const missingPaths = await findMissingRattleTreePaths(params.treeFolderPath);

  if (missingPaths.length === 0)
  {
    return { success: true, value: null };
  }

  const fix = proofKitArchiveRules.formatFix({
    kind: 'entries-missing',
    entryPaths: missingPaths.map((treePath) => treePath.path),
  });

  return {
    success: false,
    error: buildRattleTreeIncompleteError({
      folderPath: params.kitFolderPath,
      missingPaths: missingPaths,
      fix: fix,
    }),
  };
};

// Installs the proof kit of a toolchain the store holds.
export const installProofKit = async (params: {
  context: CommandContext;
  toolchain: LockedToolchain;
  plan: ProofKitInstallPlan;
}): Promise<BellResult<ProofKitInstallResult>> =>
{
  if (params.plan.kind === 'found')
  {
    return { success: true, value: { integrity: params.plan.integrity, installed: false } };
  }

  const proofKit = params.plan.proofKit;

  params.context.report({
    kind: 'activity',
    label: `Downloading and unpacking the proof kit of Rattle ${params.toolchain.rattle}, ${proofKit.sizeBytes} bytes`,
    progress: null,
  });

  const answer = await params.context.registry.fetchProofKitArchive({
    target: params.toolchain.target,
    rattle: params.toolchain.rattle,
    proofKitIntegrity: proofKit.integrity,
  });

  if (!answer.success)
  {
    return answer;
  }

  const archive = toArchiveStream({
    response: answer.value,
    archiveText: `the proof kit of Rattle ${params.toolchain.rattle} for ${params.toolchain.target}`,
  });

  if (!archive.success)
  {
    return archive;
  }

  const compilerPath = join(params.context.toolchains.getFolderPath(params.toolchain), TOOLCHAIN_COMPILER_PATH);
  const kitFolderPath = params.context.proofKits.getFolderPath(params.toolchain);
  const replaced = await params.context.proofKits.replace({
    key: params.toolchain,
    archive: archive.value,
    expectedIntegrity: proofKit.integrity,
    expectedSizeBytes: proofKit.sizeBytes,
    prepareTree: (treeFolderPath) =>
    {
      return prepareProofKitTree({
        compilerPath: compilerPath,
        treeFolderPath: treeFolderPath,
        kitFolderPath: kitFolderPath,
      });
    },
  });

  if (!replaced.success)
  {
    return replaced;
  }

  return { success: true, value: { integrity: proofKit.integrity, installed: true } };
};
