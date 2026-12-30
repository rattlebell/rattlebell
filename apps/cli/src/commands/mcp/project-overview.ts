import type { CompilerIdentity, CompilerPin } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import type { CommandContext } from '../../command.ts';
import type { ListedPartState } from '../toolchain.ts';
import type { TreeResult } from '../tree.ts';

import { toLockedBuild } from '../../lib/compiler-store.ts';
import { loadNearestProjectFiles } from '../../lib/project-files.ts';
import { findLockedToolchain } from '../../resolve/toolchain-lock.ts';
import { findProofProjectError } from '../../toolchain/project-run.ts';
import { loadProofKitState } from '../toolchain.ts';
import { treeCommand } from '../tree.ts';

type OverviewToolchain = {
  // null for a project without one.
  pin: CompilerPin | null;
  // null where the lockfile locks none for the pin.
  compiler: CompilerIdentity | null;
  isInstalled: boolean;
  proofKit: ListedPartState;
};

type ProjectReadinessReady = {
  isReady: true;
};

type ProjectReadinessBlocked = Pick<BellError, 'code' | 'fix'> & {
  isReady: false;
};

type ProjectReadiness = ProjectReadinessReady | ProjectReadinessBlocked;

export type ProjectOverview = {
  name: PackageName;
  version: Version;
  folderPath: string;
  manifest: ProjectManifest;
  toolchain: OverviewToolchain;
  // Whether bell prove can start, and the error it would end with. A toolchain that is only not on this machine yet blocks
  // nothing, since the first run loads it.
  readiness: ProjectReadiness;
  // The message of that error apart from its code and its fix, since it can quote a package; null where there is none.
  readinessMessage: string | null;
  // Every package below the project, none before the first install.
  packages: TreeResult['packages'];
};

const loadOverviewToolchain = async (params: {
  context: CommandContext;
  pin: CompilerPin | null;
  lockfile: LockfileFormat2 | null;
}): Promise<OverviewToolchain> =>
{
  const locked = params.pin === null ? null : findLockedToolchain(params.lockfile?.toolchain ?? null, params.pin);

  if (locked === null)
  {
    return { pin: params.pin, compiler: null, isInstalled: false, proofKit: 'none' };
  }

  return {
    pin: params.pin,
    compiler: locked.compiler,
    isInstalled: await params.context.compilers.has(toLockedBuild(locked)),
    proofKit: await loadProofKitState(params.context, locked),
  };
};

// What an agent needs of a project before it works in it, also of one nothing was installed in.
export const loadProjectOverview = async (context: CommandContext): Promise<BellResult<ProjectOverview>> =>
{
  const files = await loadNearestProjectFiles(context.cwd);

  if (!files.success)
  {
    return files;
  }

  const { lockfile, project } = files.value;
  const graph: BellResult<Pick<TreeResult, 'packages'>> = lockfile === null
    ? { success: true, value: { packages: [] } }
    : await treeCommand.run({ options: { depth: null, dot: false, invert: false }, positionals: [] }, context);

  if (!graph.success)
  {
    return graph;
  }

  const proofError = await findProofProjectError(context.cwd, 'bell prove');

  return {
    success: true,
    value: {
      name: project.manifest.name,
      version: project.manifest.version,
      folderPath: project.folderPath,
      manifest: project.manifest,
      toolchain: await loadOverviewToolchain({
        context: context,
        pin: project.manifest.rattle,
        lockfile: lockfile,
      }),
      readiness: proofError === null
        ? { isReady: true }
        : { isReady: false, code: proofError.code, fix: proofError.fix },
      readinessMessage: proofError === null ? null : proofError.message,
      packages: graph.value.packages,
    },
  };
};
