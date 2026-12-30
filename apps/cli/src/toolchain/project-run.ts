import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { Version } from '@rattlebell/contract/versions';
import type {
  InstalledProofToolchain,
  InstalledToolchain,
  ProjectRun,
  ProofProject,
  ProofSystem,
  UnpackedToolchain,
} from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { LockedArchives, LockedBuild, LockedRelease } from '../lib/compiler-store.ts';
import type { InstalledPackages } from '../lib/installed-packages.ts';
import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { InstalledProjectFiles } from '../lib/project-files.ts';
import type { Project } from '../lib/project.ts';
import type { ProjectWorkFolder } from '../lib/store.ts';
import type { DependencyPrograms } from '../resolve/run-choice.ts';
import type { OpeningBound } from './docker/start.ts';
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
import { loadProofProject } from '@rattlebell/proof-system/proof-crate';

import { toLockedBuild } from '../lib/compiler-store.ts';
import { loadInstalledPackages } from '../lib/installed-packages.ts';
import { findNotStoredError } from '../lib/offline.ts';
import { findMissingTarballTexts } from '../lib/package-downloads.ts';
import { reportProjectRoots } from '../lib/package-sources.ts';
import { loadInstalledProjectFiles } from '../lib/project-files.ts';
import { formatTargetOption } from '../resolve/build-target.ts';
import { formatInstallFix } from '../resolve/installed-packages.ts';
import { buildDependencyProofProject, proofProjectOutcomeToResult } from '../resolve/proof-project.ts';
import { findLockedMacToolchain, findLockedToolchain } from '../resolve/toolchain-lock.ts';
import { compilerImage } from './compiler-image.ts';
import { COMPILER_IMAGE_TEXT, explainContainerFailure, isHostCompilerHelp } from './docker/faults.ts';
import { loadDockerImageState, prepareDocker, toDockerCall } from './docker/start.ts';
import { prepareToolchainVolume } from './docker/toolchain-volume.ts';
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
import { formatLocalCompilerNotice, loadLocalCompiler } from './local-compiler.ts';
import { prepareCompilerImage } from './project-image.ts';
import {
  findFormatArchives,
  findMissingArchiveTexts,
  installArchives,
  installBuildToolchain,
  installProofToolchain,
  toLockedRelease,
} from './project-toolchain.ts';

export const CAPABILITIES_COMMAND_TEXT = 'bell capabilities';

// Once isInterrupted answers true, no program of the run starts. A command that asks it between its runs hands it on,
// though the interrupt scope runNotingInterrupt opens keeps runChildProcess from starting a child too. One that an
// interrupt simply ends leaves it out, also under bell mcp, where the scope of the call does the same.
type RunParams = Pick<ProjectRun, 'isInterrupted'> & {
  context: CommandContext;
  commandText: CompilerCommandText;
  // A run without a bound on its opening leaves it out.
  openingBound?: OpeningBound;
};

// The folder in which Docker can start, including for a published package outside a project.
type LocatedRunParams = RunParams & { folderPath: string; };

type TargetedRunParams = RunParams & {
  target: CompilerTarget;
};

type PinnedRunParams = TargetedRunParams & {
  // The first one that can do what the command asks of it; null where each one can.
  firstCompilerVersion: Version | null;
};

// The proof system with a toolchain, before anything says what it works on.
export type ToolchainRun<TToolchain extends UnpackedToolchain> = {
  proofSystem: ProofSystem;
  // The fields every run of the command shares.
  run: Pick<ProjectRun, 'reportLine' | 'isInterrupted'> & { toolchain: TToolchain; };
};

// What a command calls the proof system with, beside the work folder and the timeout, which are its own.
export type CompilerRun<TToolchain extends UnpackedToolchain> = ToolchainRun<TToolchain> & {
  run: { project: ProofProject; };
};

// Downloads the toolchain where the store lacks it.
type LoadToolchain<TKey extends LockedArchives, TToolchain extends InstalledToolchain> = (
  install: ToolchainInstallParams<TKey>,
) => Promise<BellResult<{ toolchain: TToolchain; }>>;

// The run of a command on an installed project.
type OpenedRun<TToolchain extends UnpackedToolchain> = CompilerRun<TToolchain> & {
  project: Project;
  // What the last install linked.
  lockfile: LockfileFormat2;
  // For the program a build leaves.
  programRoute: ProgramRoute;
};

export type OpenedProgramRun = OpenedRun<UnpackedToolchain>;

export type OpenedBuildRun = OpenedRun<InstalledToolchain>;

export type OpenedProofRun = OpenedRun<InstalledProofToolchain>;

// The run of a command on the files of a project alone, whatever its last install left.
export type OpenedFormatRun = ToolchainRun<InstalledToolchain> & {
  project: Project;
};

export const findPinnedToolchain = (
  files: InstalledProjectFiles,
  params: Pick<PinnedRunParams, 'commandText' | 'target' | 'firstCompilerVersion'>,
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

  const dockerFault = await prepareDocker({ ...params, folderPath: folderPath });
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
  // Forgets them, so none stands beside the failure of a later run.
  dropHeldLines: () => void;
};

const createCompilerOutput = (context: CommandContext, route: CompilerRoute): CompilerOutput =>
{
  const heldLines: string[] = [];
  const reportOutputLine = (line: string): void =>
  {
    context.report({ kind: 'compiler-output', stream: 'stderr', line: line });
  };

  return {
    reportLine: (line, isRoutine) =>
    {
      // The final error names the route that can link the program. Keep the tool's own advice in verbose and JSON logs.
      if (route.kind === 'container' && !context.reportsRoutineLines && isHostCompilerHelp(line))
      {
        return;
      }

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
    dropHeldLines: () =>
    {
      heldLines.splice(0);
    },
  };
};

// The proof system, which settles what was held back of a run before it answers: a run that failed reports the lines, and
// one with an outcome drops them. An error in the sources is such an outcome, and names its places itself.
const settleHeldLinesAfterRun = (
  proofSystem: ProofSystem,
  output: Pick<CompilerOutput, 'reportHeldLines' | 'dropHeldLines'>,
  route: CompilerRoute,
): ProofSystem =>
{
  const awaitRun = async <T>(run: Promise<BellResult<T>>): Promise<BellResult<T>> =>
  {
    const outcome = await run;

    if (outcome.success)
    {
      output.dropHeldLines();

      return outcome;
    }

    output.reportHeldLines();

    return route.kind === 'container' ? { success: false, error: explainContainerFailure(outcome.error) } : outcome;
  };

  return {
    identity: proofSystem.identity,
    proveProject: (run) => awaitRun(proofSystem.proveProject(run)),
    proveProjectInDetail: (run) => awaitRun(proofSystem.proveProjectInDetail(run)),
    buildProject: (run) => awaitRun(proofSystem.buildProject(run)),
    testProject: (run) => awaitRun(proofSystem.testProject(run)),
    loadContracts: (run) => awaitRun(proofSystem.loadContracts(run)),
    loadFunctions: (run) => awaitRun(proofSystem.loadFunctions(run)),
    loadCrateFunctions: (run) => awaitRun(proofSystem.loadCrateFunctions(run)),
    formatSources: (run) => awaitRun(proofSystem.formatSources(run)),
    lintProject: (run) => awaitRun(proofSystem.lintProject(run)),
    measureStrength: (run) => awaitRun(proofSystem.measureStrength(run)),
  };
};

// Null once the toolchain stands where the route has a container find it.
const prepareToolchainPlace = async (
  params: LocatedRunParams & {
    route: CompilerRoute;
    toolchainFolderPath: string;
    reportLine: ProjectRun['reportLine'];
  },
): Promise<BellError | null> =>
{
  if (params.route.kind === 'native' || params.route.toolchainPlace === 'folder')
  {
    return null;
  }

  return prepareToolchainVolume({
    ...toDockerCall(params),
    toolchainFolderPath: params.toolchainFolderPath,
    image: compilerImage.reference,
    imagePull: params.route.imagePull,
    openingBound: params.openingBound ?? null,
    reportCopy: () =>
    {
      params.context.report({
        kind: 'activity',
        label: 'Copying the toolchain into a Docker volume, once for this toolchain',
        progress: null,
      });
    },
    onLine: (_, line) => params.reportLine(line, false),
  });
};

// Loads the toolchain and readies the proof system on a route that was settled before. It asks for no project of the
// user: what the run works on may come from anywhere.
export const openToolchainRun = async <TKey extends LockedArchives, TToolchain extends InstalledToolchain>(
  params: LocatedRunParams & {
    route: CompilerRoute;
    key: TKey;
    loadToolchain: LoadToolchain<TKey, TToolchain>;
  },
): Promise<BellResult<ToolchainRun<TToolchain>>> =>
{
  const held = await params.context.compilers.hold(params.key.compiler);

  if (!held.success)
  {
    return held;
  }

  const image = await prepareCompilerImage({ ...params, purpose: 'run' });

  if (!image.success)
  {
    return image;
  }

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

  return prepareRun({ ...params, toolchain: loaded.value.toolchain });
};

const prepareRun = async <TToolchain extends UnpackedToolchain>(
  params: LocatedRunParams & { route: CompilerRoute; toolchain: TToolchain; },
): Promise<BellResult<ToolchainRun<TToolchain>>> =>
{
  const output = createCompilerOutput(params.context, params.route);
  const placeFault = await prepareToolchainPlace({
    ...params,
    toolchainFolderPath: params.toolchain.folderPath,
    reportLine: output.reportLine,
  });

  if (placeFault !== null)
  {
    return { success: false, error: placeFault };
  }

  const proofSystem = await params.context.buildProofSystem({ route: params.route, commandText: params.commandText });

  return {
    success: true,
    value: {
      proofSystem: settleHeldLinesAfterRun(proofSystem, output, params.route),
      run: {
        toolchain: params.toolchain,
        reportLine: output.reportLine,
        isInterrupted: params.isInterrupted,
      },
    },
  };
};

// What a run compiles, and the installed project it belongs to.
type InstalledRunProject = {
  installed: InstalledPackages;
  proofProject: ProofProject;
};

// The nearest project upward as the root of a run; it ends with not-installed where the last install is stale.
export const loadInstalledRunProject = async (
  startFolderPath: string,
  commandText: CompilerCommandText,
): Promise<BellResult<InstalledRunProject>> =>
{
  const installed = await loadInstalledPackages(startFolderPath, commandText);

  if (!installed.success)
  {
    return installed;
  }

  const proofProject = proofProjectOutcomeToResult({
    outcome: await loadProofProject({
      root: installed.value.rootSource,
      dependencies: installed.value.lockedPackages.map((lockedPackage) => lockedPackage.source),
    }),
    projectFolderPath: installed.value.project.folderPath,
    rerunCommandLine: commandText,
  });

  return proofProject.success
    ? { success: true, value: { installed: installed.value, proofProject: proofProject.value } }
    : proofProject;
};

// A run whose route and archives are settled, before anything of them is looked for.
type SettledRunParams = RunParams & {
  route: CompilerRoute;
  folderPath: string;
  findMissingFileTexts: () => Promise<string[]>;
};

// What a run on the route needs and this machine lacks.
type AbsentRunParts = {
  // false on a native route, which needs none.
  isImageAbsent: boolean;
  // What an error calls each file.
  fileTexts: string[];
};

const findAbsentRunParts = async (params: SettledRunParams): Promise<BellResult<AbsentRunParts>> =>
{
  const imageState = params.route.kind === 'native' ? null : await loadDockerImageState({
    ...params,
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
      fileTexts: await params.findMissingFileTexts(),
    },
  };
};

// null where nothing the run needs is absent.
type RefuseAbsentParts = (absent: AbsentRunParts, folderPath: string) => BellError | null;

// For a run offline, whatever the command does about an absent part online.
const buildPartsNotStoredError: RefuseAbsentParts = (absent) =>
{
  return findNotStoredError([...(absent.isImageAbsent ? [COMPILER_IMAGE_TEXT] : []), ...absent.fileTexts]);
};

// For a command that downloads nothing though it may use the network.
const findAbsentPartError = (absent: AbsentRunParts, texts: {
  // Such as "`bell run serve` downloads nothing".
  refusalText: string;
  imageFix: string;
  fileFix: string;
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

  const [fileText] = absent.fileTexts;

  return fileText === undefined ? null : {
    code: 'toolchain-not-installed',
    message: `The store does not hold ${fileText}, and ${texts.refusalText}.`,
    fix: texts.fileFix,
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

  const refusal = params.refuseAbsent(absent.value, params.folderPath);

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

type ToolchainSteps<TKey extends LockedArchives, TToolchain extends InstalledToolchain> = TargetedRunParams & {
  // Which archives the run needs of what is locked.
  toKey: (locked: LockedCompilerToolchain) => BellResult<TKey> | Promise<BellResult<TKey>>;
  // null where the run may download what is absent, which no run offline may.
  refuseAbsent: RefuseAbsentParts | null;
  loadToolchain: LoadToolchain<TKey, TToolchain>;
};

type RunSteps<TKey extends LockedArchives, TToolchain extends InstalledToolchain> =
  & PinnedRunParams
  & ToolchainSteps<TKey, TToolchain>;

type RoutedToolchainRun<TToolchain extends UnpackedToolchain> = ToolchainRun<TToolchain> & {
  route: CompilerRoute;
};

// One order for every command that runs a program of the toolchain, so the same fault comes first in each, and nothing
// is downloaded before every refusal the machine decides alone.
export const openLockedToolchain = async <TKey extends LockedArchives, TToolchain extends InstalledToolchain>(
  params: ToolchainSteps<TKey, TToolchain> & {
    // For the target of the run.
    locked: LockedCompilerToolchain;
    // Where the programs that look at the machine start, such as docker; it exists.
    folderPath: string;
    // What an error calls each file the run needs and this machine lacks, those of the toolchain among them.
    findMissingFileTexts: (key: TKey) => Promise<string[]>;
  },
): Promise<BellResult<RoutedToolchainRun<TToolchain>>> =>
{
  const machineRoute = await loadCompilerRoute(params, params.folderPath);

  if (!machineRoute.success)
  {
    return machineRoute;
  }

  // Before the look at what is absent, since no download brings a proof kit that is not locked.
  const key = await params.toKey(params.locked);

  if (!key.success)
  {
    return key;
  }

  const refuseAbsent = params.context.offline === null ? params.refuseAbsent : buildPartsNotStoredError;
  const route = refuseAbsent === null
    ? machineRoute
    : await findStoredRoute({
      ...params,
      route: machineRoute.value,
      findMissingFileTexts: () => params.findMissingFileTexts(key.value),
      refuseAbsent: refuseAbsent,
    });

  if (!route.success)
  {
    return route;
  }

  const toolchainRun = await openToolchainRun({ ...params, route: route.value, key: key.value });

  return toolchainRun.success
    ? { success: true, value: { ...toolchainRun.value, route: route.value } }
    : toolchainRun;
};

// Refuses what the project decides alone before anything of the machine.
const openPinnedToolchain = async <TKey extends LockedArchives, TToolchain extends InstalledToolchain>(
  files: InstalledProjectFiles,
  params: RunSteps<TKey, TToolchain>,
): Promise<BellResult<RoutedToolchainRun<TToolchain>>> =>
{
  const locked = findPinnedToolchain(files, params);

  if (!locked.success)
  {
    return locked;
  }

  return openLockedToolchain({
    ...params,
    locked: locked.value,
    folderPath: files.project.folderPath,
    findMissingFileTexts: (key) => findMissingArchiveTexts(params.context.compilers, key),
  });
};

const openProjectRun = async <TToolchain extends UnpackedToolchain>(
  params: TargetedRunParams,
  open: (files: InstalledProjectFiles) => Promise<BellResult<RoutedToolchainRun<TToolchain>>>,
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

  await reportProjectRoots(installed.project, params.context.report);

  const opened = await open(installed);

  if (!opened.success)
  {
    return opened;
  }

  return {
    success: true,
    value: {
      proofSystem: opened.value.proofSystem,
      run: { ...opened.value.run, project: proofProject },
      project: installed.project,
      lockfile: installed.lockfile,
      programRoute: compilerRouteToProgramRoute(opened.value.route, params.context.host),
    },
  };
};

const openRun = async <TKey extends LockedArchives, TToolchain extends InstalledToolchain>(
  params: RunSteps<TKey, TToolchain>,
): Promise<BellResult<OpenedRun<TToolchain>>> =>
{
  return openProjectRun(params, (files) => openPinnedToolchain(files, params));
};

// For a run that needs no proof kit.
export const toBuildKey = (locked: LockedCompilerToolchain): BellResult<LockedBuild> =>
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
  const { firstTestingCompilerVersion } = await import('./proof-system.ts');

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
        fileFix: `Run \`bell toolchain install${
          formatTargetOption(params.target)
        }\` in ${projectFolderPath}, then run \`${params.commandText}\` again.`,
      });
    },
    // Downloads nothing here, since refuseAbsent ended a run whose archive the store lacks.
    loadToolchain: installBuildToolchain,
  });
};

type ProgramBuildParams = TargetedRunParams & {
  // Absolute. Only for a native build on a Mac.
  compilerFolderPath: string | null;
};

export const openLocalToolchain = (
  params: LocatedRunParams & { route: CompilerRoute; toolchain: UnpackedToolchain; },
): Promise<BellResult<ToolchainRun<UnpackedToolchain>>> =>
{
  params.context.report({ kind: 'notice', text: formatLocalCompilerNotice(params.toolchain) });

  return prepareRun(params);
};

const openLocalBuild = (params: TargetedRunParams, folderPath: string): Promise<BellResult<OpenedProgramRun>> =>
{
  return openProjectRun({ ...params, target: 'aarch64-darwin' }, async (files) =>
  {
    const local = await loadLocalCompiler(folderPath);

    if (!local.success)
    {
      return local;
    }

    const route = await loadCompilerRoute({ ...params, target: 'aarch64-darwin' }, files.project.folderPath);

    if (!route.success)
    {
      return route;
    }

    const run = await openLocalToolchain({
      ...params,
      folderPath: files.project.folderPath,
      route: route.value,
      toolchain: local.value,
    });

    return run.success ? { success: true, value: { ...run.value, route: route.value } } : run;
  });
};

export const openProgramBuild = (params: ProgramBuildParams): Promise<BellResult<OpenedProgramRun>> =>
{
  return params.compilerFolderPath === null ? openBuildRun(params) : openLocalBuild(params, params.compilerFolderPath);
};

export const openStoredProgramBuild = (params: ProgramBuildParams): Promise<BellResult<OpenedProgramRun>> =>
{
  return params.compilerFolderPath === null
    ? openStoredBuildRun(params)
    : openLocalBuild(params, params.compilerFolderPath);
};

// For a command that reads what the packages of the files may do, on its way to something else: it downloads nothing for
// that, asks nobody, and shows its activity alone. Each error leads to bell capabilities, which reads the same.
export const openStoredToolchain = async (params: {
  context: CommandContext;
  commandText: ReviewingCommandText;
  // Those the command is about to write.
  files: InstalledProjectFiles;
  getLeftSeconds: () => number;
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

  return openPinnedToolchain(params.files, {
    context: quietContext,
    commandText: CAPABILITIES_COMMAND_TEXT,
    openingBound: {
      getLeftSeconds: params.getLeftSeconds,
      copyRefusal: {
        code: 'toolchain-not-installed',
        message: `Docker holds no copy of the toolchain yet, and \`${params.commandText}\` makes none for this.`,
        fix: `Run \`${CAPABILITIES_COMMAND_TEXT}\` in ${params.files.project.folderPath}, which makes it.`,
      },
    },
    target: PROVING_COMPILER_TARGET,
    firstCompilerVersion: null,
    toKey: toBuildKey,
    refuseAbsent: (absent, projectFolderPath) =>
    {
      const downloadFix = `Run \`${CAPABILITIES_COMMAND_TEXT}\` in ${projectFolderPath}, which downloads it.`;

      return findAbsentPartError(absent, {
        refusalText: `\`${params.commandText}\` downloads nothing for this`,
        imageFix: downloadFix,
        fileFix: downloadFix,
      });
    },
    loadToolchain: installBuildToolchain,
  });
};

// The opened run with a crate below the project as the root of what it compiles.
export const rootRunAtCrate = <TToolchain extends UnpackedToolchain>(
  opened: OpenedRun<TToolchain>,
  crate: Pick<DependencyPrograms, 'name' | 'programs'>,
): OpenedRun<TToolchain> =>
{
  return {
    ...opened,
    run: { ...opened.run, project: buildDependencyProofProject(opened.run.project, crate) },
  };
};

// As openStoredBuildRun, with a direct dependency of the project as the root.
export const openStoredDependencyRun = async (
  params: ProgramBuildParams & { dependency: DependencyPrograms; },
): Promise<BellResult<OpenedProgramRun>> =>
{
  const opened = await openStoredProgramBuild(params);

  return opened.success
    ? { success: true, value: rootRunAtCrate(opened.value, params.dependency) }
    : opened;
};

const proofSteps: Omit<RunSteps<LockedRelease, InstalledProofToolchain>, keyof RunParams> = {
  target: PROVING_COMPILER_TARGET,
  firstCompilerVersion: null,
  toKey: toLockedRelease,
  refuseAbsent: null,
  loadToolchain: installProofToolchain,
};

// The error a proof of the nearest project upward ends with whatever the machine holds, so a toolchain that is only not
// downloaded yet is none; null where the project is ready.
export const findProofProjectError = async (
  startFolderPath: string,
  commandText: CompilerCommandText,
): Promise<BellError | null> =>
{
  const runProject = await loadInstalledRunProject(startFolderPath, commandText);

  if (!runProject.success)
  {
    return runProject.error;
  }

  const locked = findPinnedToolchain(runProject.value.installed, { ...proofSteps, commandText: commandText });

  if (!locked.success)
  {
    return locked.error;
  }

  const release = await proofSteps.toKey(locked.value);

  return release.success ? null : release.error;
};

export const openProofRun = async (params: RunParams): Promise<BellResult<OpenedProofRun>> =>
{
  return openRun({ ...params, ...proofSteps });
};

export const openStrengthRun = async (params: RunParams): Promise<BellResult<OpenedProofRun>> =>
{
  const { firstStrengthCompilerVersion } = await import('./proof-system.ts');

  return openRun({ ...params, ...proofSteps, firstCompilerVersion: firstStrengthCompilerVersion });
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
    ? { success: true, value: { ...pinned.value, project: files.value.project } }
    : pinned;
};

// For a command that proves the project with other versions than the installed ones, so it reads no installed package.
// Offline, the error names each of the versions the package store lacks beside the missing parts of the toolchain.
export const openLockedProofRun = async (
  params: RunParams & {
    files: InstalledProjectFiles;
    // Each once.
    versions: LockedRegistryVersion[];
  },
): Promise<BellResult<ToolchainRun<InstalledProofToolchain>>> =>
{
  const locked = findPinnedToolchain(params.files, { ...params, ...proofSteps });

  if (!locked.success)
  {
    return locked;
  }

  return openLockedToolchain({
    ...params,
    ...proofSteps,
    locked: locked.value,
    folderPath: params.files.project.folderPath,
    findMissingFileTexts: async (key) =>
    {
      const tarballTexts = await findMissingTarballTexts(params.context.store, params.versions);
      const archiveTexts = await findMissingArchiveTexts(params.context.compilers, key);

      return [...tarballTexts, ...archiveTexts];
    },
  });
};

// Opens the run of a command on the installed project, then lends it the work folder the command keeps for the project.
export const runProjectCommand = async <TOpened extends OpenedBuildRun, T>(
  params: RunParams & {
    workFolderName: ProjectWorkFolder['name'];
    open: (params: RunParams) => Promise<BellResult<TOpened>>;
    run: (opened: TOpened, workFolderPath: string) => Promise<BellResult<T>>;
  },
): Promise<BellResult<T>> =>
{
  const opened = await params.open({ context: params.context, commandText: params.commandText });

  if (!opened.success)
  {
    return opened;
  }

  return params.context.store.runInProjectWorkFolder({
    projectFolderPath: opened.value.project.folderPath,
    workFolder: { name: params.workFolderName, holderText: params.commandText },
    commandText: params.commandText,
    run: (workFolderPath) => params.run(opened.value, workFolderPath),
  });
};
