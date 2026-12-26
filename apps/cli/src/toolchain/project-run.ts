import type { BellError, BellResult } from '@rattlebell/contract/errors';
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
import type { CompilerCommandText, CompilerRoute, ProgramRoute } from './host.ts';
import type { ToolchainInstallParams } from './project-toolchain.ts';

import { setTimeout as waitFor } from 'node:timers/promises';

import { buildChildProcessEnv } from '@rattlebell/child-process/child-process';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';

import { loadInstalledCrates } from '../lib/crate-manifests.ts';
import { buildInstalledProofProject } from '../resolve/proof-project.ts';
import { findLockedToolchain } from '../resolve/toolchain-lock.ts';
import { DOCKER_PROBE_TIMEOUT_MS, findDockerFault, openDockerDesktop } from './docker/client.ts';
import { offerDockerStart } from './docker/start.ts';
import {
  buildPythonUnusableError,
  compilerRouteToProgramRoute,
  findAvx2Fault,
  formatPythonNotice,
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
  // For the program a build leaves.
  programRoute: ProgramRoute;
};

export type OpenedBuildRun = OpenedRun<InstalledToolchain>;

export type OpenedProofRun = OpenedRun<InstalledProofToolchain>;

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

  const locked = findLockedToolchain(lockfile.toolchain ?? null, pin);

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

// Null once Docker answers, also where a person had bell open it.
const prepareDocker = async (params: RunParams, folderPath: string): Promise<BellError | null> =>
{
  const { context, commandText } = params;
  const env = buildChildProcessEnv(context.env);
  const findFault = (timeoutMs: number): Promise<BellError | null> =>
  {
    return findDockerFault({
      commandText: commandText,
      platform: context.host.platform,
      folderPath: folderPath,
      env: env,
      timeoutMs: timeoutMs,
    });
  };
  const fault = await findFault(DOCKER_PROBE_TIMEOUT_MS);

  if (fault === null)
  {
    return null;
  }

  return offerDockerStart({
    fault: fault,
    commandText: commandText,
    platform: context.host.platform,
    askPerson: context.askPerson,
    report: context.report,
    machine: {
      openDocker: () => openDockerDesktop({ folderPath: folderPath, env: env }),
      findFault: findFault,
      now: context.now,
      wait: waitFor,
    },
  });
};

// The route of this machine, once everything it needs of the machine answers.
const loadCompilerRoute = async (params: RunParams, folderPath: string): Promise<BellResult<CompilerRoute>> =>
{
  const isNative = isNativeCompilerHost(params.context.host);
  const route = hostToCompilerRoute({
    host: params.context.host,
    python: isNative ? await params.context.host.loadPythonProbe() : null,
    commandText: params.commandText,
  });

  if (!route.success)
  {
    return route;
  }

  // Also for a container on such a machine, which shares its CPU.
  const avx2Fault = isNative
    ? findAvx2Fault(await params.context.host.loadCpuInfoText(), params.commandText)
    : null;

  if (avx2Fault !== null)
  {
    return { success: false, error: avx2Fault };
  }

  if (route.value.kind === 'native')
  {
    return route;
  }

  const dockerFault = await prepareDocker(params, folderPath);
  const pythonFault = route.value.pythonFault;

  if (pythonFault === null)
  {
    return dockerFault === null ? route : { success: false, error: dockerFault };
  }

  if (dockerFault !== null)
  {
    return { success: false, error: buildPythonUnusableError(pythonFault, params.commandText) };
  }

  params.context.report({ kind: 'notice', text: formatPythonNotice(pythonFault, params.commandText) });

  return route;
};

type CompilerOutput = {
  reportLine: ProjectRun['reportLine'];
  // Reports the lines held back until now.
  reportHeldLines: () => void;
};

const createCompilerOutput = (context: CommandContext): CompilerOutput =>
{
  const heldLines: string[] = [];
  const reportOutputLine = (line: string): void =>
  {
    context.report({ kind: 'compiler-output', stream: 'stderr', line: line });
  };

  return {
    reportLine: (line, isRoutine) =>
    {
      if (isRoutine && !context.reportsRoutineLines)
      {
        heldLines.push(line);
      }
      else
      {
        reportOutputLine(line);
      }
    },
    reportHeldLines: () =>
    {
      heldLines.splice(0).forEach(reportOutputLine);
    },
  };
};

// The proof system, which reports what was held back of a run before it answers that the run failed. An error in the
// sources is no such failure: it is an outcome, and names its places itself.
const reportHeldLinesOnFailure = (proofSystem: ProofSystem, reportHeldLines: () => void): ProofSystem =>
{
  const awaitRun = async <T>(run: Promise<BellResult<T>>): Promise<BellResult<T>> =>
  {
    const outcome = await run;

    if (!outcome.success)
    {
      reportHeldLines();
    }

    return outcome;
  };

  return {
    identity: proofSystem.identity,
    proveProject: (run) => awaitRun(proofSystem.proveProject(run)),
    buildProject: (run) => awaitRun(proofSystem.buildProject(run)),
    loadContracts: (run) => awaitRun(proofSystem.loadContracts(run)),
  };
};

// One order for every command that runs the compiler, so the same fault comes first in each, and nothing is downloaded
// before every refusal the project and the machine decide alone.
const openRun = async <TToolchain extends InstalledToolchain>(
  params: RunParams & {
    installToolchain: (install: ToolchainInstallParams) => Promise<BellResult<{ toolchain: TToolchain; }>>;
  },
): Promise<BellResult<OpenedRun<TToolchain>>> =>
{
  const installed = await loadInstalledCrates(params.context.cwd, params.commandText);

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

  const locked = findPinnedToolchain(installed.value, params.commandText);

  if (!locked.success)
  {
    return locked;
  }

  const route = await loadCompilerRoute(params, project.folderPath);

  if (!route.success)
  {
    return route;
  }

  const install = await params.installToolchain({
    compilers: params.context.compilers,
    registry: params.context.registry,
    report: params.context.report,
    toolchain: locked.value,
  });

  if (!install.success)
  {
    return install;
  }

  const output = createCompilerOutput(params.context);
  const proofSystem = params.context.buildProofSystem({ route: route.value, commandText: params.commandText });

  return {
    success: true,
    value: {
      project: project,
      proofSystem: reportHeldLinesOnFailure(proofSystem, output.reportHeldLines),
      run: {
        project: proofProject.value,
        toolchain: install.value.toolchain,
        reportLine: output.reportLine,
      },
      programRoute: compilerRouteToProgramRoute(route.value, params.context.host),
    },
  };
};

export const openBuildRun = async (params: RunParams): Promise<BellResult<OpenedBuildRun>> =>
{
  return openRun({ ...params, installToolchain: installBuildToolchain });
};

export const openProofRun = async (params: RunParams): Promise<BellResult<OpenedProofRun>> =>
{
  return openRun({ ...params, installToolchain: installProofToolchain });
};
