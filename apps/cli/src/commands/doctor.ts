import { basename, dirname, join, resolve } from 'node:path';

import type { CompilerIdentity, CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ProgramName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { formatCompilerText } from '@rattlebell/contract/compilers';
import { collectEachResult } from '@rattlebell/contract/errors';
import { programNameSchema } from '@rattlebell/contract/names';

import type { Command, CommandContext } from '../command.ts';
import type { KeptCommand, KeptPackageRecord } from '../lib/kept-programs.ts';
import type { Block, RichText } from '../output/blocks.ts';
import type { FetchSelection } from '../resolve/build-target.ts';
import type { CompilerRoute } from '../toolchain/host.ts';
import type { ProjectStorage } from './doctor-project.ts';
import type { ListedKeptPackage } from './ls-global.ts';

import { refuseArguments } from '../command.ts';
import { findCommandPath, isCommandFolderOnPath, loadCommandPlaceState } from '../lib/command-links.ts';
import { listFolderEntries, loadRealPath } from '../lib/file-system.ts';
import { formatCount } from '../lib/format-count.ts';
import { quotePosixShellText } from '../lib/shell-arguments.ts';
import { buildNote, buildStatus, parseAsideProse, parseProse } from '../output/blocks.ts';
import { parseFetchSelection } from '../resolve/build-target.ts';
import { findMacHostFault, findNativeProgramMachine, formatPythonNotice, pythonToMacRoute } from '../toolchain/host.ts';
import { loadLocalCompiler } from '../toolchain/local-compiler.ts';
import { loadCompilerRoute } from '../toolchain/project-run.ts';
import { buildStorageBlocks, loadProjectStorage } from './doctor-project.ts';
import { buildFolderNotOnPathBlock } from './kept-command-blocks.ts';
import { buildKeptPackageBlock, isKeptPackageWhole, listKeptPackages } from './ls-global.ts';

type DoctorProblem = {
  state: 'problem';
  // The one a command that needs this part ends with.
  error: BellError;
};

type CompilerReportOk = {
  state: 'ok';
  route: CompilerRoute['kind'];
  // What would let the machine run the compiler without Docker; null where nothing would, and where it does.
  note: string | null;
};

type CompilerReport = CompilerReportOk | DoctorProblem;

type NativeProgramsReportOk = {
  state: 'ok';
  target: CompilerTarget;
  // built: a Mac compiles each program itself, which is then tested, not proved.
  origin: KeptCommand['origin'];
};

// The machine has no fault to mend: there are no programs for it.
type NativeProgramsReportUnsupported = {
  state: 'unsupported';
  reason: string;
  fix: string | null;
};

type NativeProgramsReport = NativeProgramsReportOk | NativeProgramsReportUnsupported | DoctorProblem;

type CommandPathFaultShadowed = {
  kind: 'shadowed';
  name: ProgramName;
  path: string;
  // The command a shell runs in its place.
  foundPath: string;
};

type CommandPathFaultNotFound = {
  kind: 'folder-not-on-path' | 'not-executable';
  name: ProgramName;
  path: string;
};

// Why a shell does not start a kept command whose link stands.
type CommandPathFault = CommandPathFaultShadowed | CommandPathFaultNotFound;

type KeptProgramsReportRead = {
  state: 'ok' | 'problem';
  commandFolder: string;
  // As bell ls -g lists them.
  packages: ListedKeptPackage[];
  pathFaults: CommandPathFault[];
  // The links of bell in the command folder that no readable record names.
  unrecordedLinks: string[];
};

type KeptProgramsReport = KeptProgramsReportRead | DoctorProblem;

type LocalCompilerReport =
  | { state: 'ok'; folderPath: string; compiler: CompilerIdentity; }
  | DoctorProblem;

type DoctorScope =
  | { target: CompilerTarget; localCompiler?: LocalCompilerReport; nativePrograms?: never; keptPrograms?: never; }
  | { target?: never; localCompiler?: never; nativePrograms: NativeProgramsReport; keptPrograms: KeptProgramsReport; };

type DoctorChecks =
  | (DoctorScope & { compiler: CompilerReport; project?: ProjectStorage | DoctorProblem; })
  | {
    target?: never;
    compiler?: never;
    localCompiler?: never;
    nativePrograms?: never;
    keptPrograms?: never;
    project: ProjectStorage | DoctorProblem;
  };

export type DoctorResult = DoctorChecks & {
  isHealthy: boolean;
  bellVersion: Version;
  machine: { platform: string; arch: string; };
};

// The major version of the kernel of macOS 15.
const MAC_MIN_KERNEL_VERSION = 24;

// Null also for a release nobody can read.
const findMacReleaseFault = (systemRelease: string): BellError | null =>
{
  const kernelVersion = Number.parseInt(systemRelease, 10);

  if (Number.isNaN(kernelVersion) || kernelVersion >= MAC_MIN_KERNEL_VERSION)
  {
    return null;
  }

  return {
    code: 'host-unsupported',
    message:
      `The Rattle compiler for a Mac needs macOS 15 or later, and this Mac runs an older one, with Darwin ${systemRelease}.`,
    fix: 'Update macOS. Until then, `bell build` without --target builds for x86-64 Linux in Docker.',
  };
};

const loadCompilerReport = async (
  context: CommandContext,
  systemRelease: string,
  target: CompilerTarget | null,
): Promise<CompilerReport> =>
{
  const commandText = target === 'aarch64-darwin' ? 'bell build --target aarch64-darwin' : 'bell build';

  if (target === 'aarch64-darwin')
  {
    const fault = findMacHostFault(context.host, commandText) ?? findMacReleaseFault(systemRelease);

    if (fault !== null)
    {
      return { state: 'problem', error: fault };
    }
  }

  const route = await loadCompilerRoute(
    {
      context: {
        ...context,
        // So nobody is asked to open Docker.
        askPerson: null,
        report: () =>
        {
          // The note of the report says what the route has to say.
        },
      },
      commandText: commandText,
      target: target ?? 'x86_64-linux',
    },
    context.cwd,
  );

  if (!route.success)
  {
    return { state: 'problem', error: route.error };
  }

  const pythonFault = route.value.kind === 'container' ? route.value.pythonFault : null;

  return {
    state: 'ok',
    route: route.value.kind,
    note: pythonFault === null ? null : formatPythonNotice(pythonFault, 'bell build'),
  };
};

const loadNativeProgramsReport = async (
  context: CommandContext,
  systemRelease: string,
): Promise<NativeProgramsReport> =>
{
  const machine = findNativeProgramMachine(context.host, await context.host.loadCpuInfoText());

  if (machine.kind !== 'runs')
  {
    const macFault = context.host.platform === 'darwin' ? findMacHostFault(context.host, 'bell x') : null;

    return { state: 'unsupported', reason: machine.reason, fix: macFault?.fix ?? null };
  }

  if (machine.targets[0] !== 'aarch64-darwin')
  {
    return { state: 'ok', target: machine.targets[0], origin: 'proved' };
  }

  const releaseFault = findMacReleaseFault(systemRelease);

  if (releaseFault !== null)
  {
    return { state: 'problem', error: releaseFault };
  }

  const route = pythonToMacRoute({
    python: await context.host.loadPythonProbe(),
    commandText: 'bell x',
    otherWayText: null,
  });

  return route.success
    ? { state: 'ok', target: machine.targets[0], origin: 'built' }
    : { state: 'problem', error: route.error };
};

// Null where a shell in the current folder starts the kept file, by whatever path.
const loadPathFault = async (
  context: CommandContext,
  command: KeptCommand,
): Promise<BellResult<CommandPathFault | null>> =>
{
  const pathVariable = context.env['PATH'] ?? '';
  const foundPath = await findCommandPath({
    name: command.name,
    pathVariable: pathVariable,
    currentFolderPath: context.cwd,
  });

  if (foundPath === null)
  {
    return {
      success: true,
      value: {
        kind: isCommandFolderOnPath(dirname(command.path), pathVariable) ? 'not-executable' : 'folder-not-on-path',
        name: command.name,
        path: command.path,
      },
    };
  }

  const realPaths = await collectEachResult([foundPath, command.path], loadRealPath);

  if (!realPaths.success)
  {
    return realPaths;
  }

  return {
    success: true,
    value: new Set(realPaths.value).size === 1
      ? null
      : { kind: 'shadowed', name: command.name, path: command.path, foundPath: foundPath },
  };
};

// One text for every path of a link, such as one through a linked home folder.
const loadLinkIdentity = async (linkPath: string): Promise<string> =>
{
  const folderPath = await loadRealPath(dirname(linkPath));

  return folderPath.success ? join(folderPath.value, basename(linkPath)) : linkPath;
};

const loadUnrecordedLinks = async (
  context: CommandContext,
  records: KeptPackageRecord[],
): Promise<BellResult<string[]>> =>
{
  const entries = await listFolderEntries(context.commandFolderPath);

  if (!entries.success)
  {
    return entries;
  }

  const recordedCommands = records.flatMap(({ keptPackage }) => keptPackage.success ? keptPackage.value.commands : []);
  const recordedLinks = new Set(
    await Promise.all(recordedCommands.map((command) => loadLinkIdentity(command.path))),
  );
  const places = entries.value.flatMap((entry) =>
  {
    const name = programNameSchema.safeParse(entry.name);

    return entry.isSymbolicLink() && name.success
      ? [{ programs: context.programs, name: name.data, linkPath: join(context.commandFolderPath, entry.name) }]
      : [];
  });
  const links = await collectEachResult(places, async (place): Promise<BellResult<string[]>> =>
  {
    const state = await loadCommandPlaceState(place);

    if (!state.success)
    {
      return state;
    }

    const isUnrecorded = state.value.kind === 'own-link' && !recordedLinks.has(await loadLinkIdentity(place.linkPath));

    return { success: true, value: isUnrecorded ? [place.linkPath] : [] };
  });

  return links.success ? { success: true, value: links.value.flat().toSorted() } : links;
};

const loadKeptProgramsReport = async (context: CommandContext): Promise<KeptProgramsReport> =>
{
  const records = await context.keptPrograms.loadKeptPackages();

  if (!records.success)
  {
    return { state: 'problem', error: records.error };
  }

  const unrecordedLinks = await loadUnrecordedLinks(context, records.value);

  if (!unrecordedLinks.success)
  {
    return { state: 'problem', error: unrecordedLinks.error };
  }

  const packages = await listKeptPackages(context, records.value);
  // The PATH says nothing of a command whose link or file is gone, which has that fault already.
  const standingCommands = packages.flatMap((listed) =>
  {
    return listed.kind === 'kept'
      ? listed.commands.filter((command) => command.state === 'linked' || command.state === 'outdated')
      : [];
  });
  const pathOutcomes = await collectEachResult(standingCommands, (command) => loadPathFault(context, command));

  if (!pathOutcomes.success)
  {
    return { state: 'problem', error: pathOutcomes.error };
  }

  const pathFaults = pathOutcomes.value.filter((fault) => fault !== null);
  const isHealthy = packages.every(isKeptPackageWhole) && pathFaults.length + unrecordedLinks.value.length === 0;

  return {
    state: isHealthy ? 'ok' : 'problem',
    commandFolder: context.commandFolderPath,
    packages: packages,
    pathFaults: pathFaults,
    unrecordedLinks: unrecordedLinks.value,
  };
};

// A target asks only about building for that platform. Published and globally kept programs have their own route.
const loadDoctorScope = async (
  context: CommandContext,
  systemRelease: string,
  target: CompilerTarget | null,
  compilerFolder: string | null,
): Promise<DoctorScope> =>
{
  if (target !== null)
  {
    if (compilerFolder === null)
    {
      return { target: target };
    }

    // Read the folder even if this machine cannot run it. The host has its own report.
    const folderPath = resolve(context.cwd, compilerFolder);
    const local = await loadLocalCompiler(folderPath);

    return {
      target: target,
      localCompiler: local.success
        ? { state: 'ok', compiler: local.value.compiler, folderPath: folderPath }
        : { state: 'problem', error: local.error },
    };
  }

  const [nativePrograms, keptPrograms] = await Promise.all([
    loadNativeProgramsReport(context, systemRelease),
    loadKeptProgramsReport(context),
  ]);

  return { nativePrograms: nativePrograms, keptPrograms: keptPrograms };
};

const buildProblemBlock = (title: string, error: BellError): Block =>
{
  return buildStatus({
    state: 'broken',
    title: title,
    lines: [parseProse(error.message)],
    body: [buildNote(parseAsideProse(error.fix))],
  });
};

const buildCompilerBlock = (compiler: CompilerReport, checksFolder: boolean): Block =>
{
  if (compiler.state === 'problem')
  {
    return buildProblemBlock('This machine cannot run the Rattle compiler', compiler.error);
  }

  return buildStatus({
    state: 'done',
    title: checksFolder
      ? 'This machine meets the requirements for a native Mac build'
      : `This machine runs the Rattle compiler${compiler.route === 'container' ? ' in Docker' : ''}`,
    lines: compiler.note === null ? [] : [parseProse(compiler.note)],
  });
};

const buildLocalCompilerBlock = (local: LocalCompilerReport): Block =>
{
  if (local.state === 'problem')
  {
    return buildProblemBlock('The local compiler folder could not be used', local.error);
  }

  return buildStatus({
    state: 'done',
    title: `The local compiler folder has the expected layout at ${local.folderPath}`,
    lines: [
      `VERSION names ${formatCompilerText(local.compiler)} at commit ${local.compiler.commit}.`,
      'This check runs nothing from the folder and does not verify its contents against the registry.',
    ],
  });
};

const buildNativeProgramsBlock = (nativePrograms: NativeProgramsReport): Block =>
{
  switch (nativePrograms.state)
  {
    case 'problem':
      return buildProblemBlock('This Mac cannot build and run programs natively', nativePrograms.error);
    case 'unsupported':
      return buildStatus({
        state: 'attention',
        title: 'This machine cannot run published programs natively',
        lines: [nativePrograms.reason, ...(nativePrograms.fix === null ? [] : [nativePrograms.fix])].map(parseProse),
      });
    case 'ok':
      return nativePrograms.origin === 'proved'
        ? buildStatus({ state: 'done', title: 'This machine runs published programs' })
        : buildStatus({
          state: 'done',
          title: 'This Mac can build and run programs natively, which are tested, not proved',
          lines: [parseProse('`bell toolchain ls` asks the registry which releases have a toolchain for a Mac')],
        });
  }
};

const buildPathFaultBlock = (fault: CommandPathFault): Block =>
{
  switch (fault.kind)
  {
    case 'folder-not-on-path':
      return buildFolderNotOnPathBlock(dirname(fault.path));
    case 'not-executable':
      return buildStatus({
        state: 'attention',
        title: `No shell starts ${fault.path}, since the file it leads to is not executable`,
        body: [buildNote([{ role: 'input', text: `chmod a+x ${quotePosixShellText(fault.path)}` }])],
      });
    case 'shadowed':
      return buildStatus({
        state: 'attention',
        title: `${fault.name} starts ${fault.foundPath}, not the kept ${fault.path}`,
        body: [
          buildNote(`Remove or rename the first, or put ${dirname(fault.path)} before its folder in your PATH`),
        ],
      });
  }
};

// A folder that is not on the PATH stands once, however many commands it holds.
const buildPathFaultBlocks = (faults: CommandPathFault[]): Block[] =>
{
  const foldersNotOnPath = new Set<string>();

  return faults.flatMap((fault) =>
  {
    const folderPath = dirname(fault.path);

    if (fault.kind === 'folder-not-on-path' && foldersNotOnPath.has(folderPath))
    {
      return [];
    }

    if (fault.kind === 'folder-not-on-path')
    {
      foldersNotOnPath.add(folderPath);
    }

    return [buildPathFaultBlock(fault)];
  });
};

const buildUnrecordedLinksBlock = (links: string[], hasBrokenPackage: boolean): Block =>
{
  // The links of a broken record count as unrecorded too, and only its own fix says what becomes of them.
  const fix: RichText = hasBrokenPackage
    ? parseProse(
      'They may be of a package above that could not be read. Mend that one first, then run `bell doctor` again',
    )
    : parseProse(
      'Their names stay taken for `bell add -g`. Delete each link, then add its package again if you use it',
    );

  return buildStatus({
    state: 'attention',
    title: 'bell made these links, and no record of a kept package names them',
    lines: links,
    body: [buildNote(fix)],
  });
};

const buildKeptProgramsBlocks = (keptPrograms: KeptProgramsReport): Block[] =>
{
  if ('error' in keptPrograms)
  {
    return [buildProblemBlock('The kept programs could not be checked', keptPrograms.error)];
  }

  const { packages, pathFaults, unrecordedLinks } = keptPrograms;

  if (keptPrograms.state === 'ok')
  {
    const commandCount = packages.flatMap((listed) => listed.kind === 'kept' ? listed.commands : []).length;

    return [
      buildStatus({
        state: 'done',
        title: packages.length === 0
          ? 'No programs are kept'
          : `Your PATH finds ${formatCount(commandCount, 'kept command', 'kept commands')}, each with its whole file`,
      }),
    ];
  }

  return [
    ...packages.filter((listed) => !isKeptPackageWhole(listed)).map(buildKeptPackageBlock),
    ...buildPathFaultBlocks(pathFaults),
    ...(unrecordedLinks.length === 0
      ? []
      : [buildUnrecordedLinksBlock(unrecordedLinks, packages.some((listed) => listed.kind === 'broken'))]),
  ];
};

const loadProjectReport = async (
  context: CommandContext,
  compiler: CompilerReport | null,
  selection: FetchSelection,
): Promise<ProjectStorage | DoctorProblem> =>
{
  const storage = await loadProjectStorage({
    context: context,
    selection: selection,
    usesDocker: compiler?.state === 'ok' && compiler.route === 'container',
  });

  return storage.success ? storage.value : { state: 'problem', error: storage.error };
};

const buildProjectBlocks = (project: DoctorResult['project'], target: CompilerTarget | undefined): Block[] =>
{
  if (project === undefined)
  {
    return [];
  }

  return 'error' in project
    ? [buildProblemBlock('The project could not be checked', project.error)]
    : buildStorageBlocks(project, target);
};

// Takes the release of the system as node:os names it, such as 24.6.0 for the Darwin of macOS 15.6.
export const buildDoctorCommand = (systemRelease: string): Command<'doctor', DoctorResult> =>
{
  return {
    run: async (input, context) =>
    {
      const selection = parseFetchSelection('doctor', input.options);

      if (!selection.success)
      {
        return selection;
      }

      const folder = input.options.compiler;

      if (folder === '')
      {
        return refuseArguments('doctor', '--compiler needs the path of a compiler folder.');
      }

      if (folder !== null && (selection.value.kind === 'packages' || selection.value.target !== 'aarch64-darwin'))
      {
        return refuseArguments(
          'doctor',
          'Use --compiler with --target aarch64-darwin to check an unpacked Mac compiler.',
        );
      }

      const identity = {
        bellVersion: context.bellVersion,
        machine: { platform: context.host.platform, arch: context.host.arch },
      };

      if (selection.value.kind === 'packages')
      {
        if (!input.options.project)
        {
          return refuseArguments(
            'doctor',
            'Use --packages-only with --project to check the files for an offline install.',
          );
        }

        context.report({ kind: 'activity', label: 'Checking the packages of the project', progress: null });
        const project = await loadProjectReport(context, null, selection.value);

        return { success: true, value: { ...identity, project: project, isHealthy: project.state === 'ok' } };
      }

      const { target, isBuildOnly } = selection.value;

      if (isBuildOnly && !input.options.project)
      {
        return refuseArguments(
          'doctor',
          'Use --build-only with --project to check the files needed for offline builds.',
        );
      }

      context.report({ kind: 'activity', label: 'Checking this machine', progress: null });

      const [compiler, scope] = await Promise.all([
        loadCompilerReport(context, systemRelease, target),
        loadDoctorScope(context, systemRelease, target, folder),
      ]);
      const project = input.options.project
        ? await loadProjectReport(context, compiler, folder === null ? selection.value : { kind: 'packages' })
        : null;
      const reports = [compiler, scope.localCompiler, scope.nativePrograms, scope.keptPrograms, project];

      return {
        success: true,
        value: {
          isHealthy: reports.every((report) => report?.state !== 'problem'),
          ...identity,
          compiler: compiler,
          ...scope,
          ...(project === null ? {} : { project: project }),
        },
      };
    },
    blocks: (result) =>
    {
      if (result.compiler === undefined)
      {
        return buildProjectBlocks(result.project, undefined);
      }

      const target = result.target === undefined ? '' : ` for ${result.target}`;

      return [
        buildNote(`bell ${result.bellVersion} on ${result.machine.platform}/${result.machine.arch}${target}`),
        buildCompilerBlock(result.compiler, result.localCompiler !== undefined),
        ...(result.localCompiler === undefined ? [] : [buildLocalCompilerBlock(result.localCompiler)]),
        ...(result.target === undefined
          ? [buildNativeProgramsBlock(result.nativePrograms), ...buildKeptProgramsBlocks(result.keptPrograms)]
          : []),
        ...buildProjectBlocks(result.project, result.target),
      ];
    },
    exitStatus: (result) => result.isHealthy ? 0 : 1,
  };
};
