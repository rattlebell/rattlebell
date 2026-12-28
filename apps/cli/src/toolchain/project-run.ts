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
import type { LockedBuild, LockedRelease } from '../lib/compiler-store.ts';
import type { InstalledCrates } from '../lib/crate-manifests.ts';
import type { InstalledProjectFiles } from '../lib/project-files.ts';
import type { Project } from '../lib/project.ts';
import type { DependencyPrograms } from '../resolve/run-choice.ts';
import type { CompilerCommandText, CompilerRoute, ProgramRoute } from './host.ts';
import type { NeededArchives, ToolchainInstallParams } from './project-toolchain.ts';

import { setTimeout as waitFor } from 'node:timers/promises';

import { buildChildProcessEnv } from '@rattlebell/child-process/child-process';
import { compilerTargetTexts, PROVING_COMPILER_TARGET } from '@rattlebell/contract/compilers';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';

import { loadInstalledCrates } from '../lib/crate-manifests.ts';
import { findNotStoredError } from '../lib/offline.ts';
import { formatTargetOption } from '../resolve/build-target.ts';
import { formatInstallFix } from '../resolve/installed-packages.ts';
import { buildDependencyProofProject, buildInstalledProofProject } from '../resolve/proof-project.ts';
import { findLockedMacToolchain, findLockedToolchain } from '../resolve/toolchain-lock.ts';
import { compilerImage } from './compiler-image.ts';
import { DOCKER_PROBE_TIMEOUT_MS, findDockerFault, hasDockerImage, openDockerDesktop } from './docker/client.ts';
import { buildMissingImageError, COMPILER_IMAGE_TEXT } from './docker/faults.ts';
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
import {
  findMissingArchiveTexts,
  installBuildToolchain,
  installProofToolchain,
  toArchivesKey,
} from './project-toolchain.ts';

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

// Downloads the toolchain where the store lacks it.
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
export const loadCompilerRoute = async (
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
  installed: InstalledCrates;
  proofProject: ProofProject;
};

// The nearest project upward as the root of a run; it ends with not-installed where the last install is stale.
export const loadInstalledRunProject = async (
  startFolderPath: string,
  commandText: CompilerCommandText,
): Promise<BellResult<InstalledRunProject>> =>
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

// Whether the machine holds the image of the container route.
export const hasCompilerImage = (params: RunParams, folderPath: string): Promise<BellResult<boolean>> =>
{
  return hasDockerImage({
    image: compilerImage.reference,
    commandText: params.commandText,
    platform: params.context.host.platform,
    folderPath: folderPath,
    env: buildChildProcessEnv(params.context.env),
    timeoutMs: DOCKER_PROBE_TIMEOUT_MS,
  });
};

// What a run on the route needs and this machine lacks.
type AbsentRunParts = {
  // false on a native route, which needs none.
  isImageAbsent: boolean;
  // What an error calls each archive.
  archiveTexts: string[];
};

const findAbsentRunParts = async (
  params: RunParams & {
    route: CompilerRoute;
    archivesKey: LockedBuild | LockedRelease;
    projectFolderPath: string;
  },
): Promise<BellResult<AbsentRunParts>> =>
{
  const image: BellResult<boolean> = params.route.kind === 'native'
    ? { success: true, value: true }
    : await hasCompilerImage(params, params.projectFolderPath);

  if (!image.success)
  {
    return image;
  }

  return {
    success: true,
    value: {
      isImageAbsent: !image.value,
      archiveTexts: await findMissingArchiveTexts(params.context.compilers, params.archivesKey),
    },
  };
};

// null where nothing the run needs is absent.
type RefuseAbsentParts = (absent: AbsentRunParts, projectFolderPath: string) => BellError | null;

// For a run offline, whatever the command does about an absent part online.
const buildPartsNotStoredError: RefuseAbsentParts = (absent) =>
{
  return findNotStoredError([...(absent.isImageAbsent ? [COMPILER_IMAGE_TEXT] : []), ...absent.archiveTexts]);
};

// The route of a run that downloads nothing, or why it cannot start.
const refuseAbsentParts = async (
  params: Parameters<typeof findAbsentRunParts>[0] & { refuseAbsent: RefuseAbsentParts; },
): Promise<BellResult<CompilerRoute>> =>
{
  const absent = await findAbsentRunParts(params);

  if (!absent.success)
  {
    return absent;
  }

  const refusal = params.refuseAbsent(absent.value, params.projectFolderPath);

  if (refusal !== null)
  {
    return { success: false, error: refusal };
  }

  // The image may go between the look at it and the run.
  return {
    success: true,
    value: params.route.kind === 'native' ? params.route : { ...params.route, imagePull: 'never' },
  };
};

// One order for every command that runs the compiler, so the same fault comes first in each, and nothing is downloaded
// before every refusal the project and the machine decide alone.
const openRun = async <TToolchain extends InstalledToolchain>(
  params: TargetedRunParams & {
    archives: NeededArchives;
    // null where the run may download what is absent, which no run offline may.
    refuseAbsent: RefuseAbsentParts | null;
    loadToolchain: LoadToolchain<TToolchain>;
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

  const runProject = await loadInstalledRunProject(params.context.cwd, params.commandText);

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

  // Before the look at what is absent, since no download brings a proof kit the lockfile does not lock.
  const archivesKey = toArchivesKey(locked.value, params.archives);

  if (!archivesKey.success)
  {
    return archivesKey;
  }

  const refuseAbsent = params.context.offline === null ? params.refuseAbsent : buildPartsNotStoredError;
  const route = refuseAbsent === null
    ? machineRoute
    : await refuseAbsentParts({
      context: params.context,
      commandText: params.commandText,
      route: machineRoute.value,
      archivesKey: archivesKey.value,
      projectFolderPath: project.folderPath,
      refuseAbsent: refuseAbsent,
    });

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
    loadToolchain: params.loadToolchain,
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

export const openBuildRun = async (params: TargetedRunParams): Promise<BellResult<OpenedBuildRun>> =>
{
  return openRun({
    ...params,
    archives: 'build',
    refuseAbsent: null,
    loadToolchain: installBuildToolchain,
  });
};

// As openBuildRun, for a command that downloads nothing: what is not on this machine ends it.
export const openStoredBuildRun = async (params: TargetedRunParams): Promise<BellResult<OpenedBuildRun>> =>
{
  return openRun({
    ...params,
    archives: 'build',
    refuseAbsent: (absent, projectFolderPath) =>
    {
      if (absent.isImageAbsent)
      {
        return buildMissingImageError(params.commandText);
      }

      const [archiveText] = absent.archiveTexts;

      return archiveText === undefined ? null : {
        code: 'toolchain-not-installed',
        message: `The store does not hold ${archiveText}, and \`${params.commandText}\` downloads nothing.`,
        fix: `Run \`bell toolchain install${
          formatTargetOption(params.target)
        }\` in ${projectFolderPath}, then run \`${params.commandText}\` again.`,
      };
    },
    loadToolchain: installBuildToolchain,
  });
};

// As openStoredBuildRun, with a direct dependency of the project as the root.
export const openStoredDependencyRun = async (
  params: TargetedRunParams & { dependency: DependencyPrograms; },
): Promise<BellResult<OpenedBuildRun>> =>
{
  const opened = await openStoredBuildRun(params);

  if (!opened.success)
  {
    return opened;
  }

  return {
    success: true,
    value: {
      ...opened.value,
      run: {
        ...opened.value.run,
        project: buildDependencyProofProject(opened.value.run.project, params.dependency),
      },
    },
  };
};

export const openProofRun = async (params: RunParams): Promise<BellResult<OpenedProofRun>> =>
{
  return openRun({
    ...params,
    target: PROVING_COMPILER_TARGET,
    archives: 'release',
    refuseAbsent: null,
    loadToolchain: installProofToolchain,
  });
};
