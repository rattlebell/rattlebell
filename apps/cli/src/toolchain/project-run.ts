import type { ChildProcessTimeout } from '@rattlebell/child-process/child-process';
import type { BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';
import type {
  InstalledProofToolchain,
  InstalledToolchain,
  ProjectRun,
  ProofProject,
  ProofSystem,
} from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { InstalledProjectFiles } from '../lib/project-files.ts';
import type { Project } from '../lib/project.ts';
import type { CompilerCommandText, CompilerRoute } from './host.ts';

import { buildChildProcessEnv } from '@rattlebell/child-process/child-process';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';

import { loadInstalledCrates } from '../lib/crate-manifests.ts';
import { buildInstalledProofProject } from '../resolve/proof-project.ts';
import { findLockedToolchain } from '../resolve/toolchain-lock.ts';
import { findDockerFault } from './docker/client.ts';
import {
  buildPythonUnusableError,
  findAvx2Fault,
  formatPythonNotice,
  HOST_COMPILER_TARGET,
  hostToCompilerRoute,
  isNativeCompilerHost,
} from './host.ts';
import { installBuildToolchain, installProofToolchain } from './project-toolchain.ts';

type RunParams = {
  context: CommandContext;
  commandText: CompilerCommandText;
};

// What a command calls the proof system with, beside the work folder and the timeout, which are its own.
type OpenedRun<TToolchain extends InstalledToolchain> = {
  project: Project;
  proofSystem: ProofSystem;
  // The fields every run of the command shares.
  run: Pick<ProjectRun, 'reportLine'> & { project: ProofProject; toolchain: TToolchain; };
  // False when the machine does not run a program built for x86-64 Linux.
  isProgramRunnable: boolean;
};

export type OpenedBuildRun = OpenedRun<InstalledToolchain>;

export type OpenedProofRun = OpenedRun<InstalledProofToolchain>;

// An engine that starts answers within seconds; one that hangs must not hold the command.
const dockerProbeTimeout: ChildProcessTimeout = { afterMs: 30_000, graceMs: 1000 };

const findPinnedToolchain = (
  files: InstalledProjectFiles,
  commandText: CompilerCommandText,
): BellResult<LockedCompilerToolchain> =>
{
  const { project, lockfile } = files;
  const pin = project.manifest.rattle;

  if (pin === null)
  {
    return {
      success: false,
      error: {
        code: 'toolchain-not-pinned',
        message: `${MANIFEST_FILE_NAME} of ${project.manifest.name} pins no toolchain, and ${commandText} needs one.`,
        fix:
          `Run \`bell toolchain install\` in ${project.folderPath}, which pins the newest toolchain, then run \`${commandText}\` again.`,
      },
    };
  }

  const locked = findLockedToolchain(lockfile.toolchain ?? null, { pin: pin, target: HOST_COMPILER_TARGET });

  if (locked === null)
  {
    return {
      success: false,
      error: {
        code: 'toolchain-not-installed',
        message: `${MANIFEST_FILE_NAME} pins ${pin}, which ${LOCKFILE_FILE_NAME} does not lock.`,
        fix: `Run \`bell install\` in ${project.folderPath}, then run \`${commandText}\` again.`,
      },
    };
  }

  return { success: true, value: locked };
};

// The route of this machine, once everything it needs of the machine answers.
const loadCompilerRoute = async (params: RunParams, folderPath: string): Promise<BellResult<CompilerRoute>> =>
{
  const { context, commandText } = params;
  const isNative = isNativeCompilerHost(context.host);
  const python = isNative ? await context.host.loadPythonProbe() : null;
  const route = hostToCompilerRoute({ host: context.host, python: python, commandText: commandText });

  if (!route.success)
  {
    return route;
  }

  // Also for a container on such a machine, which shares its CPU.
  const avx2Fault = isNative ? findAvx2Fault(await context.host.loadCpuInfoText(), commandText) : null;

  if (avx2Fault !== null)
  {
    return { success: false, error: avx2Fault };
  }

  if (route.value.kind === 'native')
  {
    return route;
  }

  const dockerFault = await findDockerFault({
    commandText: commandText,
    folderPath: folderPath,
    env: buildChildProcessEnv(context.env),
    timeout: dockerProbeTimeout,
  });

  if (python === null || python.kind === 'found')
  {
    return dockerFault === null ? route : { success: false, error: dockerFault };
  }

  if (dockerFault !== null)
  {
    return { success: false, error: buildPythonUnusableError(python, commandText) };
  }

  context.report({ kind: 'notice', text: formatPythonNotice(python, commandText) });

  return route;
};

// One order for every command that runs the compiler, so the same fault comes first in each, and nothing is downloaded
// before every refusal the project and the machine decide alone.
const openRun = async <TToolchain extends InstalledToolchain>(
  params: RunParams & {
    installToolchain: (locked: LockedCompilerToolchain) => Promise<BellResult<{ toolchain: TToolchain; }>>;
  },
): Promise<BellResult<OpenedRun<TToolchain>>> =>
{
  const { context, commandText } = params;
  const installed = await loadInstalledCrates(context.cwd, commandText);

  if (!installed.success)
  {
    return installed;
  }

  const { project } = installed.value;
  const proofProject = buildInstalledProofProject(installed.value);

  if (!proofProject.success)
  {
    return proofProject;
  }

  const locked = findPinnedToolchain(installed.value, commandText);

  if (!locked.success)
  {
    return locked;
  }

  const route = await loadCompilerRoute(params, project.folderPath);

  if (!route.success)
  {
    return route;
  }

  const install = await params.installToolchain(locked.value);

  if (!install.success)
  {
    return install;
  }

  return {
    success: true,
    value: {
      project: project,
      proofSystem: context.buildProofSystem({ route: route.value, commandText: commandText }),
      run: {
        project: proofProject.value,
        toolchain: install.value.toolchain,
        reportLine: (line) =>
        {
          context.report({ kind: 'compiler-output', stream: 'stderr', line: line });
        },
      },
      isProgramRunnable: isNativeCompilerHost(context.host),
    },
  };
};

export const openBuildRun = async (params: RunParams): Promise<BellResult<OpenedBuildRun>> =>
{
  const { compilers, registry, report } = params.context;

  return openRun({
    ...params,
    installToolchain: (locked) =>
    {
      return installBuildToolchain({ compilers: compilers, registry: registry, report: report, toolchain: locked });
    },
  });
};

export const openProofRun = async (params: RunParams): Promise<BellResult<OpenedProofRun>> =>
{
  const { compilers, registry, report } = params.context;

  return openRun({
    ...params,
    installToolchain: (locked) =>
    {
      return installProofToolchain({ compilers: compilers, registry: registry, report: report, toolchain: locked });
    },
  });
};
