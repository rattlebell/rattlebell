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
import { loadInstalledRunProject } from '../../toolchain/project-run.ts';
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

type InstallStateCurrent = {
  isInstalled: true;
};

type InstallStateMissing = Pick<BellError, 'code' | 'fix'> & {
  isInstalled: false;
};

type InstallState = InstallStateCurrent | InstallStateMissing;

export type ProjectOverview = {
  name: PackageName;
  version: Version;
  folderPath: string;
  manifest: ProjectManifest;
  toolchain: OverviewToolchain;
  // Whether the project is ready for a command that runs the compiler, and the error one would end with.
  install: InstallState;
  // The message of that error apart from its code and its fix, since it can quote a package; null where there is none.
  installMessage: string | null;
  // Every package below the project, none before the first install.
  packages: TreeResult['packages'];
};

const loadOverviewToolchain = async (
  context: CommandContext,
  pin: CompilerPin | null,
  lockfile: LockfileFormat2 | null,
): Promise<OverviewToolchain> =>
{
  const locked = pin === null ? null : findLockedToolchain(lockfile?.toolchain ?? null, pin);

  if (locked === null)
  {
    return { pin: pin, compiler: null, isInstalled: false, proofKit: 'none' };
  }

  return {
    pin: pin,
    compiler: locked.compiler,
    isInstalled: await context.compilers.has(toLockedBuild(locked)),
    proofKit: await loadProofKitState(context, locked),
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
    : await treeCommand.run({ options: { depth: null }, positionals: [] }, context);

  if (!graph.success)
  {
    return graph;
  }

  const installed = await loadInstalledRunProject(context.cwd, 'bell prove');

  return {
    success: true,
    value: {
      name: project.manifest.name,
      version: project.manifest.version,
      folderPath: project.folderPath,
      manifest: project.manifest,
      toolchain: await loadOverviewToolchain(context, project.manifest.rattle, lockfile),
      install: installed.success
        ? { isInstalled: true }
        : { isInstalled: false, code: installed.error.code, fix: installed.error.fix },
      installMessage: installed.success ? null : installed.error.message,
      packages: graph.value.packages,
    },
  };
};
