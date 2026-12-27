import type { CompilerTarget } from '@rattlebell/contract/compilers';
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
import { compilerTargetTexts, PROVING_COMPILER_TARGET } from '@rattlebell/contract/compilers';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';

import { loadInstalledCrates } from '../lib/crate-manifests.ts';
import { formatTargetOption } from '../resolve/build-target.ts';
import { formatInstallFix } from '../resolve/installed-packages.ts';
import { buildInstalledProofProject } from '../resolve/proof-project.ts';
import { findLockedMacToolchain, findLockedToolchain } from '../resolve/toolchain-lock.ts';
import { compilerImage } from './compiler-image.ts';
import { DOCKER_PROBE_TIMEOUT_MS, findDockerFault, findMissingImageFault, openDockerDesktop } from './docker/client.ts';
import { offerDockerStart } from './docker/start.ts';
import {
  buildPythonUnusableError,
  compilerRouteToProgramRoute,
  findAvx2Fault,
  findMacHostFault,
  formatPythonNotice,
  hostToCompilerRoute,
  isNativeCompilerHost,
  pythonToMacRoute,
} from './host.ts';
import { findStoredBuildToolchain, installBuildToolchain, installProofToolchain } from './project-toolchain.ts';

type RunParams = {
  context: CommandContext;
  commandText: CompilerCommandText;
};

type TargetedRunParams = RunParams & {
  target: CompilerTarget;
};

// What a command calls the proof system with, beside the work folder and the timeout, which are its own.
export type CompilerRun<TToolchain extends InstalledToolchain> = {
  proofSystem: ProofSystem;
  // The fields every run of the command shares.
  run: Pick<ProjectRun, 'reportLine'> & { project: ProofProject; toolchain: TToolchain; };
};

type InstallToolchain<TToolchain extends InstalledToolchain> = (
  install: ToolchainInstallParams,
) => Promise<BellResult<{ toolchain: TToolchain; }>>;

// The run of a command on an installed project.
type OpenedRun<TToolchain extends InstalledToolchain> = CompilerRun<TToolchain> & {
  project: Project;
  // For the program a build leaves.
  programRoute: ProgramRoute;
};

export type OpenedBuildRun = OpenedRun<InstalledToolchain>;

export type OpenedProofRun = OpenedRun<InstalledProofToolchain>;

const findPinnedToolchain = (
  files: InstalledProjectFiles,
  { commandText, target }: TargetedRunParams,
): BellResult<LockedCompilerToolchain> =>
{
  const { project, lockfile } = files;
  const pin = project.manifest.rattle;
  const installCommandText = `bell toolchain install${formatTargetOption(target)}`;

  if (pin === null)
  {
    return {
      success: false,
      error: {
        code: 'toolchain-not-pinned',
        message: `${MANIFEST_FILE_NAME} of ${project.manifest.name} pins no toolchain, and ${commandText} needs one.`,
        fix:
          `Run \`${installCommandText}\` in ${project.folderPath}, which pins the newest toolchain, then run \`${commandText}\` again.`,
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
        fix: formatInstallFix({
          installCommandLine: 'bell install',
          projectFolderPath: project.folderPath,
          rerunCommandLine: commandText,
        }),
      },
    };
  }

  if (target === PROVING_COMPILER_TARGET)
  {
    return { success: true, value: locked };
  }

  const lockedForMac = findLockedMacToolchain(lockfile, locked.compiler);

  if (lockedForMac === null)
  {
    return {
      success: false,
      error: {
        code: 'toolchain-not-installed',
        message: `${LOCKFILE_FILE_NAME} locks no toolchain ${pin} for ${compilerTargetTexts[target]}.`,
        fix: formatInstallFix({
          installCommandLine: installCommandText,
          projectFolderPath: project.folderPath,
          rerunCommandLine: commandText,
        }),
      },
    };
  }

  return { success: true, value: lockedForMac };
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
const loadCompilerRoute = async (
  params: TargetedRunParams,
  folderPath: string,
): Promise<BellResult<CompilerRoute>> =>
{
  if (params.target === 'aarch64-darwin')
  {
    return pythonToMacRoute({
      python: await params.context.host.loadPythonProbe(),
      commandText: params.commandText,
      otherWayText: 'Without --target, `bell` builds for x86-64 Linux in Docker and needs no Python.',
    });
  }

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

// Installs the toolchain and readies the proof system on a route that was settled before. It asks for no project of the
// user: the crates may come from anywhere.
export const openCompilerRun = async <TToolchain extends InstalledToolchain>(
  params: RunParams & {
    route: CompilerRoute;
    toolchain: LockedCompilerToolchain;
    project: ProofProject;
    installToolchain: InstallToolchain<TToolchain>;
  },
): Promise<BellResult<CompilerRun<TToolchain>>> =>
{
  const install = await params.installToolchain({
    compilers: params.context.compilers,
    registry: params.context.registry,
    report: params.context.report,
    toolchain: params.toolchain,
  });

  if (!install.success)
  {
    return install;
  }

  const output = createCompilerOutput(params.context);
  const proofSystem = params.context.buildProofSystem({ route: params.route, commandText: params.commandText });

  return {
    success: true,
    value: {
      proofSystem: reportHeldLinesOnFailure(proofSystem, output.reportHeldLines),
      run: {
        project: params.project,
        toolchain: install.value.toolchain,
        reportLine: output.reportLine,
      },
    },
  };
};

const findTargetHostFault = (params: TargetedRunParams): BellError | null =>
{
  return params.target === 'aarch64-darwin' ? findMacHostFault(params.context.host, params.commandText) : null;
};

type CompilerRunPlan = {
  toolchain: LockedCompilerToolchain;
  route: CompilerRoute;
};

// What every run asks of the lockfile and the machine, before anything is downloaded.
const planCompilerRun = async (
  params: TargetedRunParams & { files: InstalledProjectFiles; },
): Promise<BellResult<CompilerRunPlan>> =>
{
  const locked = findPinnedToolchain(params.files, params);

  if (!locked.success)
  {
    return locked;
  }

  const route = await loadCompilerRoute(params, params.files.project.folderPath);

  return route.success ? { success: true, value: { toolchain: locked.value, route: route.value } } : route;
};

const openPlannedRun = async <TToolchain extends InstalledToolchain>(
  params: RunParams & {
    project: Project;
    proofProject: ProofProject;
    plan: CompilerRunPlan;
    installToolchain: InstallToolchain<TToolchain>;
  },
): Promise<BellResult<OpenedRun<TToolchain>>> =>
{
  const compilerRun = await openCompilerRun({
    context: params.context,
    commandText: params.commandText,
    ...params.plan,
    project: params.proofProject,
    installToolchain: params.installToolchain,
  });

  if (!compilerRun.success)
  {
    return compilerRun;
  }

  return {
    success: true,
    value: {
      ...compilerRun.value,
      project: params.project,
      programRoute: compilerRouteToProgramRoute(params.plan.route, params.context.host),
    },
  };
};

// One order for every command that runs the compiler, so the same fault comes first in each, and nothing is downloaded
// before every refusal the project and the machine decide alone.
const openRun = async <TToolchain extends InstalledToolchain>(
  params: TargetedRunParams & { installToolchain: InstallToolchain<TToolchain>; },
): Promise<BellResult<OpenedRun<TToolchain>>> =>
{
  // Before the project, since nothing in it helps a machine that is no Mac.
  const targetHostFault = findTargetHostFault(params);

  if (targetHostFault !== null)
  {
    return { success: false, error: targetHostFault };
  }

  const installed = await loadInstalledCrates(params.context.cwd, params.commandText);

  if (!installed.success)
  {
    return installed;
  }

  const proofProject = buildInstalledProofProject(installed.value, params.commandText);

  if (!proofProject.success)
  {
    return proofProject;
  }

  const plan = await planCompilerRun({ ...params, files: installed.value });

  if (!plan.success)
  {
    return plan;
  }

  return openPlannedRun({
    context: params.context,
    commandText: params.commandText,
    project: installed.value.project,
    proofProject: proofProject.value,
    plan: plan.value,
    installToolchain: params.installToolchain,
  });
};

export const openBuildRun = async (params: TargetedRunParams): Promise<BellResult<OpenedBuildRun>> =>
{
  return openRun({ ...params, installToolchain: installBuildToolchain });
};

// As openBuildRun, for a command that downloads nothing: what is not on this machine ends it. It takes the files and the
// project from the caller, who read them to find what to build.
export const openStoredBuildRun = async (
  params: TargetedRunParams & {
    files: InstalledProjectFiles;
    proofProject: ProofProject;
  },
): Promise<BellResult<OpenedBuildRun>> =>
{
  const { context, commandText } = params;
  const { project } = params.files;
  const targetHostFault = findTargetHostFault(params);

  if (targetHostFault !== null)
  {
    return { success: false, error: targetHostFault };
  }

  const plan = await planCompilerRun(params);

  if (!plan.success)
  {
    return plan;
  }

  const { toolchain, route } = plan.value;
  const missingImageFault = route.kind === 'container'
    ? await findMissingImageFault({
      image: compilerImage.reference,
      commandText: commandText,
      platform: context.host.platform,
      folderPath: project.folderPath,
      env: buildChildProcessEnv(context.env),
      timeoutMs: DOCKER_PROBE_TIMEOUT_MS,
    })
    : null;

  if (missingImageFault !== null)
  {
    return { success: false, error: missingImageFault };
  }

  return openPlannedRun({
    context: context,
    commandText: commandText,
    project: project,
    proofProject: params.proofProject,
    // The image may go between the look at it and the run.
    plan: { toolchain: toolchain, route: route.kind === 'container' ? { ...route, imagePull: 'never' } : route },
    installToolchain: (install) =>
    {
      return findStoredBuildToolchain({
        compilers: install.compilers,
        toolchain: install.toolchain,
        projectFolderPath: project.folderPath,
        commandText: commandText,
      });
    },
  });
};

export const openProofRun = async (params: RunParams): Promise<BellResult<OpenedProofRun>> =>
{
  return openRun({ ...params, target: PROVING_COMPILER_TARGET, installToolchain: installProofToolchain });
};
