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
import type { InstalledCrates } from '../lib/crate-manifests.ts';
import type { InstalledProjectFiles } from '../lib/project-files.ts';
import type { Project } from '../lib/project.ts';
import type { DependencyPrograms } from '../resolve/dependency-programs.ts';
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
import { buildDependencyProofProject, buildInstalledProofProject } from '../resolve/proof-project.ts';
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

// Installs the toolchain, or finds it in the store alone.
type LoadToolchain<TToolchain extends InstalledToolchain> = (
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

// Loads the toolchain and readies the proof system on a route that was settled before. It asks for no project of the
// user: the crates may come from anywhere.
export const openCompilerRun = async <TToolchain extends InstalledToolchain>(
  params: RunParams & {
    route: CompilerRoute;
    toolchain: LockedCompilerToolchain;
    project: ProofProject;
    loadToolchain: LoadToolchain<TToolchain>;
  },
): Promise<BellResult<CompilerRun<TToolchain>>> =>
{
  const loaded = await params.loadToolchain({
    compilers: params.context.compilers,
    registry: params.context.registry,
    report: params.context.report,
    toolchain: params.toolchain,
  });

  if (!loaded.success)
  {
    return loaded;
  }

  const output = createCompilerOutput(params.context);
  const proofSystem = params.context.buildProofSystem({ route: params.route, commandText: params.commandText });

  return {
    success: true,
    value: {
      proofSystem: reportHeldLinesOnFailure(proofSystem, output.reportHeldLines),
      run: {
        project: params.project,
        toolchain: loaded.value.toolchain,
        reportLine: output.reportLine,
      },
    },
  };
};

// What a run compiles, and the installed project it belongs to.
type InstalledRunProject = {
  installed: InstalledProjectFiles;
  proofProject: ProofProject;
};

// The nearest project upward as the root of a run; it ends with not-installed where the last install is stale.
export const loadInstalledRunProject = async (
  startFolderPath: string,
  commandText: CompilerCommandText,
): Promise<BellResult<InstalledRunProject & { installed: InstalledCrates; }>> =>
{
  const installed = await loadInstalledCrates(startFolderPath, commandText);

  if (!installed.success)
  {
    return installed;
  }

  const proofProject = buildInstalledProofProject(installed.value, commandText);

  return proofProject.success
    ? { success: true, value: { installed: installed.value, proofProject: proofProject.value } }
    : proofProject;
};

// One order for every command that runs the compiler, so the same fault comes first in each, and nothing is downloaded
// before every refusal the project and the machine decide alone.
const openRun = async <TToolchain extends InstalledToolchain>(
  params: TargetedRunParams & {
    loadRunProject: () => Promise<BellResult<InstalledRunProject>>;
    // The route the run takes in place of the one of this machine, or why it takes none.
    readyRoute: (route: CompilerRoute, projectFolderPath: string) => Promise<BellResult<CompilerRoute>>;
    loadToolchain: (
      install: ToolchainInstallParams,
      projectFolderPath: string,
    ) => ReturnType<LoadToolchain<TToolchain>>;
  },
): Promise<BellResult<OpenedRun<TToolchain>>> =>
{
  // Before the project, since nothing in it helps a machine that is no Mac.
  const macHostFault = params.target === 'aarch64-darwin'
    ? findMacHostFault(params.context.host, params.commandText)
    : null;

  if (macHostFault !== null)
  {
    return { success: false, error: macHostFault };
  }

  const runProject = await params.loadRunProject();

  if (!runProject.success)
  {
    return runProject;
  }

  const { installed, proofProject } = runProject.value;
  const { project } = installed;
  const locked = findPinnedToolchain(installed, params);

  if (!locked.success)
  {
    return locked;
  }

  const machineRoute = await loadCompilerRoute(params, project.folderPath);

  if (!machineRoute.success)
  {
    return machineRoute;
  }

  const route = await params.readyRoute(machineRoute.value, project.folderPath);

  if (!route.success)
  {
    return route;
  }

  const compilerRun = await openCompilerRun({
    context: params.context,
    commandText: params.commandText,
    route: route.value,
    toolchain: locked.value,
    project: proofProject,
    loadToolchain: (install) => params.loadToolchain(install, project.folderPath),
  });

  if (!compilerRun.success)
  {
    return compilerRun;
  }

  return {
    success: true,
    value: {
      ...compilerRun.value,
      project: project,
      programRoute: compilerRouteToProgramRoute(route.value, params.context.host),
    },
  };
};

const keepMachineRoute = (route: CompilerRoute): Promise<BellResult<CompilerRoute>> =>
{
  return Promise.resolve({ success: true, value: route });
};

// The route with an image that is on this machine and that Docker never downloads.
const readyStoredRoute = async (
  params: RunParams & { route: CompilerRoute; projectFolderPath: string; },
): Promise<BellResult<CompilerRoute>> =>
{
  if (params.route.kind === 'native')
  {
    return { success: true, value: params.route };
  }

  const missingImageFault = await findMissingImageFault({
    image: compilerImage.reference,
    commandText: params.commandText,
    platform: params.context.host.platform,
    folderPath: params.projectFolderPath,
    env: buildChildProcessEnv(params.context.env),
    timeoutMs: DOCKER_PROBE_TIMEOUT_MS,
  });

  // The image may go between the look at it and the run.
  return missingImageFault === null
    ? { success: true, value: { ...params.route, imagePull: 'never' } }
    : { success: false, error: missingImageFault };
};

export const openBuildRun = async (params: TargetedRunParams): Promise<BellResult<OpenedBuildRun>> =>
{
  return openRun({
    ...params,
    loadRunProject: () => loadInstalledRunProject(params.context.cwd, params.commandText),
    readyRoute: keepMachineRoute,
    loadToolchain: installBuildToolchain,
  });
};

// Downloads nothing: what is not on this machine ends it.
const openStoredRun = async (
  params: TargetedRunParams & { loadRunProject: () => Promise<BellResult<InstalledRunProject>>; },
): Promise<BellResult<OpenedBuildRun>> =>
{
  return openRun({
    ...params,
    readyRoute: (route, projectFolderPath) =>
    {
      return readyStoredRoute({
        context: params.context,
        commandText: params.commandText,
        route: route,
        projectFolderPath: projectFolderPath,
      });
    },
    loadToolchain: (install, projectFolderPath) =>
    {
      return findStoredBuildToolchain({
        compilers: install.compilers,
        toolchain: install.toolchain,
        projectFolderPath: projectFolderPath,
        commandText: params.commandText,
      });
    },
  });
};

// As openBuildRun, for a command that downloads nothing.
export const openStoredBuildRun = async (params: TargetedRunParams): Promise<BellResult<OpenedBuildRun>> =>
{
  return openStoredRun({
    ...params,
    loadRunProject: () => loadInstalledRunProject(params.context.cwd, params.commandText),
  });
};

// As openStoredBuildRun, for a dependency of a project that is loaded already.
export const openStoredDependencyRun = async (
  params: TargetedRunParams & { installed: InstalledCrates; dependency: DependencyPrograms; },
): Promise<BellResult<OpenedBuildRun>> =>
{
  const proofProject = buildDependencyProofProject({
    installed: params.installed,
    name: params.dependency.name,
    programs: params.dependency.programs,
    rerunCommandLine: params.commandText,
  });

  if (!proofProject.success)
  {
    return proofProject;
  }

  const runProject: InstalledRunProject = { installed: params.installed, proofProject: proofProject.value };

  return openStoredRun({
    context: params.context,
    commandText: params.commandText,
    target: params.target,
    loadRunProject: () => Promise.resolve({ success: true, value: runProject }),
  });
};

export const openProofRun = async (params: RunParams): Promise<BellResult<OpenedProofRun>> =>
{
  return openRun({
    ...params,
    target: PROVING_COMPILER_TARGET,
    loadRunProject: () => loadInstalledRunProject(params.context.cwd, params.commandText),
    readyRoute: keepMachineRoute,
    loadToolchain: installProofToolchain,
  });
};
