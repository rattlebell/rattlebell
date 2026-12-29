import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { Version } from '@rattlebell/contract/versions';
import type {
  InstalledProofToolchain,
  InstalledToolchain,
  ProjectRun,
  ProofProject,
  ProofRun,
  ProofSystem,
} from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { LockedArchives, LockedBuild } from '../lib/compiler-store.ts';
import type { InstalledCrates } from '../lib/crate-manifests.ts';
import type { InstalledProjectFiles } from '../lib/project-files.ts';
import type { Project } from '../lib/project.ts';
import type { DependencyPrograms } from '../resolve/run-choice.ts';
import type { CompilerCommandText, CompilerRoute, ProgramRoute, ReviewingCommandText } from './host.ts';
import type { ToolchainInstallParams } from './project-toolchain.ts';

import {
  compilerPinToRelease,
  compilerTargetTexts,
  DEFAULT_COMPILER_DISTRIBUTION,
  formatCompilerPin,
  PROVING_COMPILER_TARGET,
} from '@rattlebell/contract/compilers';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { compareVersions } from '@rattlebell/contract/versions';

import { toLockedBuild } from '../lib/compiler-store.ts';
import { loadInstalledCrates } from '../lib/crate-manifests.ts';
import { findNotStoredError } from '../lib/offline.ts';
import { loadInstalledProjectFiles } from '../lib/project-files.ts';
import { formatTargetOption } from '../resolve/build-target.ts';
import { formatInstallFix } from '../resolve/installed-packages.ts';
import { buildDependencyProofProject, buildInstalledProofProject } from '../resolve/proof-project.ts';
import { findLockedMacToolchain, findLockedToolchain } from '../resolve/toolchain-lock.ts';
import { compilerImage } from './compiler-image.ts';
import { COMPILER_IMAGE_TEXT } from './docker/faults.ts';
import { loadDockerImageState, prepareDocker } from './docker/start.ts';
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
  findFormatArchives,
  findMissingArchiveTexts,
  installArchives,
  installBuildToolchain,
  installProofToolchain,
  toLockedRelease,
} from './project-toolchain.ts';
import { firstTestingCompilerVersion } from './proof-system.ts';

export const CAPABILITIES_COMMAND_TEXT = 'bell capabilities';

type RunParams = {
  context: CommandContext;
  commandText: CompilerCommandText;
};

type TargetedRunParams = RunParams & {
  target: CompilerTarget;
};

type PinnedRunParams = TargetedRunParams & {
  // The first one that can do what the command asks of it; null where each one can.
  firstCompilerVersion: Version | null;
};

// The proof system with a toolchain, before anything says what it works on.
export type ToolchainRun<TToolchain extends InstalledToolchain> = {
  proofSystem: ProofSystem;
  // The fields every run of the command shares.
  run: Pick<ProjectRun, 'reportLine'> & { toolchain: TToolchain; };
};

// What a command calls the proof system with, beside the work folder and the timeout, which are its own.
export type CompilerRun<TToolchain extends InstalledToolchain> = ToolchainRun<TToolchain> & {
  run: { project: ProofProject; };
};

// Downloads the toolchain where the store lacks it.
type LoadToolchain<TKey extends LockedArchives, TToolchain extends InstalledToolchain> = (
  install: ToolchainInstallParams<TKey>,
) => Promise<BellResult<{ toolchain: TToolchain; }>>;

// The run of a command on an installed project.
type OpenedRun<TToolchain extends InstalledToolchain> = CompilerRun<TToolchain> & {
  project: Project;
  // What the last install linked.
  lockfile: LockfileFormat2;
  // For the program a build leaves.
  programRoute: ProgramRoute;
};

export type OpenedBuildRun = OpenedRun<InstalledToolchain>;

export type OpenedProofRun = OpenedRun<InstalledProofToolchain>;

// The run of a command on the files of a project alone, whatever its last install left.
export type OpenedFormatRun = ToolchainRun<InstalledToolchain> & {
  project: Project;
};

const findPinnedToolchain = (
  files: InstalledProjectFiles,
  params: PinnedRunParams,
): BellResult<LockedCompilerToolchain> =>
{
  const { project, lockfile } = files;
  const pin = project.manifest.rattle;
  const installCommandText = `bell toolchain install${formatTargetOption(params.target)}`;

  if (pin === null)
  {
    return {
      success: false,
      error: {
        code: 'toolchain-not-pinned',
        message:
          `${MANIFEST_FILE_NAME} of ${project.manifest.name} pins no toolchain, and ${params.commandText} needs one.`,
        fix:
          `Run \`${installCommandText}\` in ${project.folderPath}, which pins the newest toolchain, then run \`${params.commandText}\` again.`,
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
          rerunCommandLine: params.commandText,
        }),
      },
    };
  }

  if (
    params.firstCompilerVersion !== null
    && compareVersions(compilerPinToRelease(pin).name, params.firstCompilerVersion) < 0
  )
  {
    const firstPin = formatCompilerPin({
      distribution: DEFAULT_COMPILER_DISTRIBUTION,
      name: params.firstCompilerVersion,
    });

    return {
      success: false,
      error: {
        code: 'toolchain-too-old',
        message:
          `${MANIFEST_FILE_NAME} pins ${pin}, and ${params.commandText} needs the version ${params.firstCompilerVersion} or a newer one.`,
        fix: formatInstallFix({
          installCommandLine: `bell toolchain install ${firstPin}`,
          projectFolderPath: project.folderPath,
          rerunCommandLine: params.commandText,
        }),
      },
    };
  }

  if (params.target === PROVING_COMPILER_TARGET)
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
        message: `${LOCKFILE_FILE_NAME} locks no toolchain ${pin} for ${compilerTargetTexts[params.target]}.`,
        fix: formatInstallFix({
          installCommandLine: installCommandText,
          projectFolderPath: project.folderPath,
          rerunCommandLine: params.commandText,
        }),
      },
    };
  }

  return { success: true, value: lockedForMac };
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

  const dockerFault = await prepareDocker({
    context: params.context,
    commandText: params.commandText,
    folderPath: folderPath,
  });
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
    proveProjectInDetail: (run) => awaitRun(proofSystem.proveProjectInDetail(run)),
    buildProject: (run) => awaitRun(proofSystem.buildProject(run)),
    testProject: (run) => awaitRun(proofSystem.testProject(run)),
    loadContracts: (run) => awaitRun(proofSystem.loadContracts(run)),
    loadFunctions: (run) => awaitRun(proofSystem.loadFunctions(run)),
    formatSources: (run) => awaitRun(proofSystem.formatSources(run)),
    lintProject: (run) => awaitRun(proofSystem.lintProject(run)),
  };
};

// Loads the toolchain and readies the proof system on a route that was settled before. It asks for no project of the
// user: what the run works on may come from anywhere.
export const openToolchainRun = async <TKey extends LockedArchives, TToolchain extends InstalledToolchain>(
  params: RunParams & {
    route: CompilerRoute;
    key: TKey;
    loadToolchain: LoadToolchain<TKey, TToolchain>;
  },
): Promise<BellResult<ToolchainRun<TToolchain>>> =>
{
  const loaded = await params.loadToolchain({
    compilers: params.context.compilers,
    registry: params.context.registry,
    report: params.context.report,
    key: params.key,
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

// A run whose route and archives are settled, before anything of them is looked for.
type SettledRunParams = RunParams & {
  route: CompilerRoute;
  key: LockedArchives;
  projectFolderPath: string;
};

// What a run on the route needs and this machine lacks.
type AbsentRunParts = {
  // false on a native route, which needs none.
  isImageAbsent: boolean;
  // What an error calls each archive.
  archiveTexts: string[];
};

const findAbsentRunParts = async (params: SettledRunParams): Promise<BellResult<AbsentRunParts>> =>
{
  const imageState = params.route.kind === 'native' ? null : await loadDockerImageState({
    context: params.context,
    commandText: params.commandText,
    folderPath: params.projectFolderPath,
    image: compilerImage.reference,
  });

  if (imageState?.kind === 'unavailable')
  {
    return { success: false, error: imageState.error };
  }

  return {
    success: true,
    value: {
      isImageAbsent: imageState?.kind === 'missing',
      archiveTexts: await findMissingArchiveTexts(params.context.compilers, params.key),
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

// For a command that downloads nothing though it may use the network.
const findAbsentPartError = (absent: AbsentRunParts, texts: {
  // Such as "`bell run serve` downloads nothing".
  refusalText: string;
  imageFix: string;
  archiveFix: string;
}): BellError | null =>
{
  if (absent.isImageAbsent)
  {
    return {
      code: 'docker-run-failed',
      message: `This machine does not hold ${COMPILER_IMAGE_TEXT}, and ${texts.refusalText}.`,
      fix: texts.imageFix,
    };
  }

  const [archiveText] = absent.archiveTexts;

  return archiveText === undefined ? null : {
    code: 'toolchain-not-installed',
    message: `The store does not hold ${archiveText}, and ${texts.refusalText}.`,
    fix: texts.archiveFix,
  };
};

// The route of a run that downloads nothing, or why it cannot start.
const findStoredRoute = async (
  params: SettledRunParams & { refuseAbsent: RefuseAbsentParts; },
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

type RunSteps<TKey extends LockedArchives, TToolchain extends InstalledToolchain> = PinnedRunParams & {
  // Which archives the run needs of what the lockfile locks.
  toKey: (locked: LockedCompilerToolchain) => BellResult<TKey> | Promise<BellResult<TKey>>;
  // null where the run may download what is absent, which no run offline may.
  refuseAbsent: RefuseAbsentParts | null;
  loadToolchain: LoadToolchain<TKey, TToolchain>;
};

// One order for every command that runs a program of the toolchain, so the same fault comes first in each, and nothing
// is downloaded before every refusal the project and the machine decide alone.
const openPinnedToolchain = async <TKey extends LockedArchives, TToolchain extends InstalledToolchain>(
  files: InstalledProjectFiles,
  params: RunSteps<TKey, TToolchain>,
): Promise<BellResult<ToolchainRun<TToolchain> & { route: CompilerRoute; }>> =>
{
  const projectFolderPath = files.project.folderPath;
  const locked = findPinnedToolchain(files, params);

  if (!locked.success)
  {
    return locked;
  }

  const machineRoute = await loadCompilerRoute(params, projectFolderPath);

  if (!machineRoute.success)
  {
    return machineRoute;
  }

  // Before the look at what is absent, since no download brings a proof kit the lockfile does not lock.
  const key = await params.toKey(locked.value);

  if (!key.success)
  {
    return key;
  }

  const refuseAbsent = params.context.offline === null ? params.refuseAbsent : buildPartsNotStoredError;
  const route = refuseAbsent === null
    ? machineRoute
    : await findStoredRoute({
      context: params.context,
      commandText: params.commandText,
      route: machineRoute.value,
      key: key.value,
      projectFolderPath: projectFolderPath,
      refuseAbsent: refuseAbsent,
    });

  if (!route.success)
  {
    return route;
  }

  const toolchainRun = await openToolchainRun({
    context: params.context,
    commandText: params.commandText,
    route: route.value,
    key: key.value,
    loadToolchain: params.loadToolchain,
  });

  return toolchainRun.success
    ? { success: true, value: { ...toolchainRun.value, route: route.value } }
    : toolchainRun;
};

const openRun = async <TKey extends LockedArchives, TToolchain extends InstalledToolchain>(
  params: RunSteps<TKey, TToolchain>,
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
  const pinned = await openPinnedToolchain(installed, params);

  if (!pinned.success)
  {
    return pinned;
  }

  return {
    success: true,
    value: {
      proofSystem: pinned.value.proofSystem,
      run: { ...pinned.value.run, project: proofProject },
      project: installed.project,
      lockfile: installed.lockfile,
      programRoute: compilerRouteToProgramRoute(pinned.value.route, params.context.host),
    },
  };
};

const toBuildKey = (locked: LockedCompilerToolchain): BellResult<LockedBuild> =>
{
  return { success: true, value: toLockedBuild(locked) };
};

export const openBuildRun = async (params: TargetedRunParams): Promise<BellResult<OpenedBuildRun>> =>
{
  return openRun({
    ...params,
    firstCompilerVersion: null,
    toKey: toBuildKey,
    refuseAbsent: null,
    loadToolchain: installBuildToolchain,
  });
};

// As openBuildRun, since tests need no proof kit, with a compiler that can run them.
export const openTestRun = async (params: RunParams): Promise<BellResult<OpenedBuildRun>> =>
{
  return openRun({
    ...params,
    target: PROVING_COMPILER_TARGET,
    firstCompilerVersion: firstTestingCompilerVersion,
    toKey: toBuildKey,
    refuseAbsent: null,
    loadToolchain: installBuildToolchain,
  });
};

// As openBuildRun, for a command that downloads nothing: what is not on this machine ends it.
export const openStoredBuildRun = async (params: TargetedRunParams): Promise<BellResult<OpenedBuildRun>> =>
{
  return openRun({
    ...params,
    firstCompilerVersion: null,
    toKey: toBuildKey,
    refuseAbsent: (absent, projectFolderPath) =>
    {
      return findAbsentPartError(absent, {
        refusalText: `\`${params.commandText}\` downloads nothing`,
        imageFix: `Run \`bell build\`, which downloads the image, then run \`${params.commandText}\` again.`,
        archiveFix: `Run \`bell toolchain install${
          formatTargetOption(params.target)
        }\` in ${projectFolderPath}, then run \`${params.commandText}\` again.`,
      });
    },
    // Downloads nothing here, since refuseAbsent ended a run whose archive the store lacks.
    loadToolchain: installBuildToolchain,
  });
};

// For a command that reads what the packages of the files may do, on its way to something else: it downloads nothing for
// that, asks nobody, and shows its activity alone. Each error leads to bell capabilities, which reads the same.
export const openStoredToolchain = async (params: {
  context: CommandContext;
  commandText: ReviewingCommandText;
  // Those the command is about to write.
  files: InstalledProjectFiles;
}): Promise<BellResult<ToolchainRun<InstalledToolchain>>> =>
{
  const quietContext: CommandContext = {
    ...params.context,
    askPerson: null,
    report: (event) =>
    {
      if (event.kind === 'activity')
      {
        params.context.report(event);
      }
    },
  };
  const pinned = await openPinnedToolchain(params.files, {
    context: quietContext,
    commandText: CAPABILITIES_COMMAND_TEXT,
    target: PROVING_COMPILER_TARGET,
    firstCompilerVersion: null,
    toKey: toBuildKey,
    refuseAbsent: (absent, projectFolderPath) =>
    {
      const downloadFix = `Run \`${CAPABILITIES_COMMAND_TEXT}\` in ${projectFolderPath}, which downloads it.`;

      return findAbsentPartError(absent, {
        refusalText: `\`${params.commandText}\` downloads nothing for this`,
        imageFix: downloadFix,
        archiveFix: downloadFix,
      });
    },
    loadToolchain: installBuildToolchain,
  });

  return pinned.success
    ? { success: true, value: { proofSystem: pinned.value.proofSystem, run: pinned.value.run } }
    : pinned;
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
    firstCompilerVersion: null,
    toKey: toLockedRelease,
    refuseAbsent: null,
    loadToolchain: installProofToolchain,
  });
};

// For a command that reads no installed package, so a stale install stops nothing.
export const openFormatRun = async (params: RunParams): Promise<BellResult<OpenedFormatRun>> =>
{
  const files = await loadInstalledProjectFiles(params.context.cwd, params.commandText);

  if (!files.success)
  {
    return files;
  }

  const pinned = await openPinnedToolchain(files.value, {
    ...params,
    target: PROVING_COMPILER_TARGET,
    firstCompilerVersion: null,
    toKey: async (locked) =>
    {
      return { success: true, value: await findFormatArchives(params.context.compilers, locked) };
    },
    refuseAbsent: null,
    loadToolchain: installArchives,
  });

  return pinned.success
    ? {
      success: true,
      value: { proofSystem: pinned.value.proofSystem, run: pinned.value.run, project: files.value.project },
    }
    : pinned;
};

// Opens the run of a command that needs the proof kit and keeps its work folder, which bears its name.
export const runProofKitCommand = async <T>(params: {
  context: CommandContext;
  name: 'prove' | 'lint';
  run: (opened: OpenedProofRun, proofRun: ProofRun) => Promise<BellResult<T>>;
}): Promise<BellResult<T>> =>
{
  const commandText = `bell ${params.name}` as const;
  const opened = await openProofRun({ context: params.context, commandText: commandText });

  if (!opened.success)
  {
    return opened;
  }

  return params.context.store.runInProjectWorkFolder({
    projectFolderPath: opened.value.project.folderPath,
    workFolder: { name: params.name, holderText: commandText },
    commandText: commandText,
    run: (workFolderPath) =>
    {
      return params.run(opened.value, { ...opened.value.run, workFolderPath: workFolderPath, timeoutSeconds: null });
    },
  });
};
