import type { UnboundedProcessEnd } from '@rattlebell/child-process/foreground-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName, ScriptName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { BuildMode } from '@rattlebell/proof-system/proof-system';

import type { Command, CommandContext } from '../command.ts';
import type { Project } from '../lib/project.ts';
import type { BuildCommand, BuildVariant } from '../resolve/build-command.ts';
import type { DependencyProgram } from '../resolve/dependency-programs.ts';
import type { DependencyPrograms, RunCallRest } from '../resolve/run-choice.ts';
import type { RunningScript } from '../resolve/running-scripts.ts';
import type { OpenedBuildRun } from '../toolchain/project-run.ts';

import { processEndToExitStatus } from '@rattlebell/child-process/foreground-process';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { collectEachResult } from '@rattlebell/contract/errors';
import { getDirectDependencies } from '@rattlebell/contract/manifest';
import { findOwnEntry, formatPackageDisplayName, listPackageNames, scriptNameSchema } from '@rattlebell/contract/names';
import { getRootCrate, listProgramNames, namePackagePrograms } from '@rattlebell/proof-system/proof-project';

import { loadDependencyPrograms, loadFolderInternalCrates, loadFolderPrograms } from '../lib/installed-crates.ts';
import { formatPackageCall, parsePackageArgument, parsePackageNameArgument } from '../lib/package-arguments.ts';
import { loadProject } from '../lib/project.ts';
import { findRegistryOption } from '../lib/registry.ts';
import { buildNamedRunCommand, parseBuildCommand, toBuildCall } from '../resolve/build-command.ts';
import {
  buildDependencyPrograms,
  chooseDependencyProgram,
  findCrateNameError,
  findDependencyProgram,
  formatDependencyProgramNotice,
  listDirectDependencyCrates,
} from '../resolve/dependency-programs.ts';
import { chooseProgram } from '../resolve/program-choice.ts';
import {
  buildNameBesideProgramError,
  buildPackageWithoutNameError,
  buildUnknownNameError,
  findScriptOptionError,
  formatKeptArgumentsClause,
} from '../resolve/run-choice.ts';
import { findScriptChainError, parseRunningScripts, RUNNING_SCRIPTS_VARIABLE } from '../resolve/running-scripts.ts';
import { runBuiltProgram } from '../toolchain/program-run.ts';
import { isStartInterruptShared } from '../toolchain/program-start.ts';
import {
  buildDependencySourcesTexts,
  buildFolderFaultsError,
  buildOpenedProject,
  buildProjectSourcesTexts,
} from '../toolchain/project-build.ts';
import {
  loadInstalledRunProject,
  openBuildRun,
  openStoredBuildRun,
  openStoredDependencyRun,
} from '../toolchain/project-run.ts';
import { runScript } from '../toolchain/script-run.ts';

type RunResultScript = {
  kind: 'script';
  name: ScriptName;
  // Of the script: its exit code, or 128 plus the number of the signal that ended it.
  exitStatus: number;
};

type BuiltProgramRun = {
  // Of the build before the run: release for bell run --release.
  mode: BuildMode;
  outputPath: string;
  // Of the program: its exit code, or 128 plus the number of the signal that ended it.
  exitStatus: number;
};

type RunResultProgram = BuiltProgramRun & {
  kind: 'program';
  name: ProgramName;
};

type RunResultDependencyProgram = BuiltProgramRun & {
  kind: 'dependency-program';
  name: ProgramName;
  package: PackageName;
  // As installed.
  version: Version;
};

export type RunResult = RunResultScript | RunResultProgram | RunResultDependencyProgram;

const buildNoProgramError = (packageText: string, variant: BuildVariant): BellError =>
{
  return {
    code: 'invalid-request',
    message: `${packageText} is a library, so there is no program to run.`,
    fix: `Run \`bell ${toBuildCall('build', variant)}\` to compile the library, or \`bell ${
      toBuildCall('run', variant)
    }\` in a project that has a program: at its root, such as src/main.rt, or beside it, such as bins/serve/src/main.rt.`,
  };
};

const chooseProjectProgram = (params: {
  packageName: PackageName;
  programNames: ProgramName[];
  wantedName: string | null;
  // Of this call, for the commands a fix names.
  variant: BuildVariant;
  programArguments: string[];
}): BellResult<ProgramName> =>
{
  const packageText = formatPackageDisplayName(params.packageName);
  const [firstName, ...otherNames] = params.programNames;

  if (firstName === undefined)
  {
    return { success: false, error: buildNoProgramError(packageText, params.variant) };
  }

  return chooseProgram({
    packageName: params.packageName,
    programNames: [firstName, ...otherNames],
    wantedName: params.wantedName,
    packageText: packageText,
    formatCall: (programName) => `bell ${toBuildCall('run', params.variant)} --bin ${programName}`,
    keptArgumentsClause: formatKeptArgumentsClause({ hasProgramArguments: params.programArguments.length > 0 }, 1),
    unknownNameCode: 'invalid-request',
  });
};

const runOpenedProgram = async (params: {
  context: CommandContext;
  command: BuildCommand;
  opened: OpenedBuildRun;
  // Of the root of the run.
  programName: ProgramName;
  programArguments: string[];
  // Said once the program is built, before it takes the terminal; null says nothing.
  startNotice: string | null;
}): Promise<BellResult<BuiltProgramRun>> =>
{
  const build = await buildOpenedProject({
    opened: params.opened,
    context: params.context,
    command: params.command,
  });

  if (!build.success)
  {
    return build;
  }

  const program = build.value.programs.find((entry) => entry.name === params.programName);

  if (program === undefined)
  {
    throw new Error(`The build left no program ${params.programName}.`);
  }

  if (params.startNotice !== null)
  {
    params.context.report({ kind: 'notice', text: params.startNotice });
  }

  const end = await runBuiltProgram({
    context: params.context,
    commandText: params.command.text,
    route: params.opened.programRoute,
    folderPath: params.opened.project.folderPath,
    packageName: getRootCrate(params.opened.run.project).name,
    target: params.command.target,
    programPath: program.path,
    programArguments: params.programArguments,
  });

  if (!end.success)
  {
    return end;
  }

  return {
    success: true,
    value: {
      mode: params.command.mode,
      outputPath: program.path,
      exitStatus: processEndToExitStatus(end.value),
    },
  };
};

const runOwnProgram = async (params: {
  context: CommandContext;
  command: BuildCommand;
  opened: OpenedBuildRun;
  programName: ProgramName;
  programArguments: string[];
}): Promise<BellResult<RunResultProgram>> =>
{
  const run = await runOpenedProgram({ ...params, startNotice: null });

  return run.success
    ? { success: true, value: { kind: 'program', name: params.programName, ...run.value } }
    : run;
};

const runChosenProgram = async (params: {
  context: CommandContext;
  command: BuildCommand;
  // Of --bin, as a person typed it; null takes the default program.
  wantedName: string | null;
  programArguments: string[];
}): Promise<BellResult<RunResultProgram>> =>
{
  const opened = await openBuildRun({
    context: params.context,
    commandText: params.command.text,
    target: params.command.target,
  });

  if (!opened.success)
  {
    return opened;
  }

  const { project, run } = opened.value;
  const programName = chooseProjectProgram({
    packageName: project.manifest.name,
    programNames: listProgramNames(run.project),
    wantedName: params.wantedName,
    variant: params.command,
    programArguments: params.programArguments,
  });

  if (programName.success)
  {
    return runOwnProgram({
      context: params.context,
      command: params.command,
      opened: opened.value,
      programName: programName.value,
      programArguments: params.programArguments,
    });
  }

  const folders = [getRootCrate(run.project).internalCrates, run.project.programs];

  if (!folders.some((entries) => entries.faults.length > 0))
  {
    return programName;
  }

  // A fault below bins/, or a program that stands below crates/, can be why it is missing, and the build names it.
  const build = await buildOpenedProject({
    opened: opened.value,
    context: params.context,
    command: params.command,
  });

  return build.success ? programName : build;
};

type NamedRun = {
  context: CommandContext;
  project: Project;
  // Names the call by its name.
  command: BuildCommand;
  call: RunCallRest;
  programArguments: string[];
};

const loadNamedRun = async (params: {
  context: CommandContext;
  // Of --package; null without it.
  packageName: PackageName | null;
  name: string;
  call: RunCallRest;
  programArguments: string[];
}): Promise<BellResult<NamedRun>> =>
{
  const project = await loadProject(params.context.cwd);
  const command = buildNamedRunCommand({
    variant: params.call.variant,
    options: { package: params.packageName === null ? null : formatPackageDisplayName(params.packageName) },
    words: [params.name],
  });

  return project.success
    ? {
      success: true,
      value: {
        context: params.context,
        project: project.value,
        command: command,
        call: params.call,
        programArguments: params.programArguments,
      },
    }
    : project;
};

const runProjectScript = async (
  params: NamedRun & {
    script: { name: ScriptName; command: string; };
    options: { release: boolean; target: string | null; };
  },
): Promise<BellResult<RunResultScript>> =>
{
  const optionError = findScriptOptionError({ name: params.script.name, options: params.options, call: params.call });

  if (optionError !== null)
  {
    return { success: false, error: optionError };
  }

  const outerScripts = parseRunningScripts(params.context.env[RUNNING_SCRIPTS_VARIABLE] ?? null);
  const runningScript: RunningScript = {
    projectFolderPath: params.project.folderPath,
    name: params.script.name,
    isInterruptShared: isStartInterruptShared(params.context),
  };
  const chainError = findScriptChainError(outerScripts, runningScript);

  if (chainError !== null)
  {
    return { success: false, error: chainError };
  }

  const end: BellResult<UnboundedProcessEnd> = await runScript({
    context: params.context,
    projectFolderPath: params.project.folderPath,
    commandText: params.command.text,
    command: params.script.command,
    programArguments: params.programArguments,
    runningScripts: [...outerScripts, runningScript],
  });

  if (!end.success)
  {
    return end;
  }

  return {
    success: true,
    value: { kind: 'script', name: params.script.name, exitStatus: processEndToExitStatus(end.value) },
  };
};

const runStoredProgram = async (
  params: NamedRun & { programName: ProgramName; },
): Promise<BellResult<RunResultProgram>> =>
{
  const opened = await openStoredBuildRun({
    context: params.context,
    commandText: params.command.text,
    target: params.command.target,
  });

  return opened.success
    ? runOwnProgram({
      context: params.context,
      command: params.command,
      opened: opened.value,
      programName: params.programName,
      programArguments: params.programArguments,
    })
    : opened;
};

// Every direct dependency; none, without a look at the lockfile, where the manifest lists none. A stale install is
// refused before any dependency is searched, also where the lockfile lacks one.
const loadInstalledDependencies = async (namedRun: NamedRun): Promise<BellResult<DependencyPrograms[]>> =>
{
  if (listPackageNames(getDirectDependencies(namedRun.project.manifest)).length === 0)
  {
    return { success: true, value: [] };
  }

  const runProject = await loadInstalledRunProject(namedRun.context.cwd, namedRun.command.text);

  if (!runProject.success)
  {
    return runProject;
  }

  // Only here a person picks a package by its name and is told which one runs, so it has to be the one the lockfile holds.
  const nameError = findCrateNameError({
    installed: runProject.value.installed,
    rerunCommandLine: namedRun.command.text,
  });

  if (nameError !== null)
  {
    return { success: false, error: nameError };
  }

  return collectEachResult(
    listDirectDependencyCrates(runProject.value.proofProject),
    async (crate): Promise<BellResult<DependencyPrograms>> =>
    {
      const programs = await loadDependencyPrograms(crate);

      return programs.success
        ? { success: true, value: buildDependencyPrograms(crate, programs.value) }
        : programs;
    },
  );
};

// Builds it from the installed source, since only the registry knows the proved file, and a run by name never asks it.
const runDependencyProgram = async (
  params: NamedRun & { program: DependencyProgram; },
): Promise<BellResult<RunResultDependencyProgram>> =>
{
  const { dependency, programName } = params.program;
  const opened = await openStoredDependencyRun({
    context: params.context,
    commandText: params.command.text,
    target: params.command.target,
    dependency: dependency,
  });

  if (!opened.success)
  {
    return opened;
  }

  const run = await runOpenedProgram({
    context: params.context,
    command: params.command,
    opened: opened.value,
    programName: programName,
    programArguments: params.programArguments,
    startNotice: formatDependencyProgramNotice(params.program),
  });

  return run.success
    ? {
      success: true,
      value: {
        kind: 'dependency-program',
        name: programName,
        package: dependency.name,
        version: dependency.version,
        ...run.value,
      },
    }
    : run;
};

// Asks the one dependency alone, so no script and no program of the project hides its program.
const runPackageProgram = async (params: {
  context: CommandContext;
  packageName: PackageName;
  name: string;
  call: RunCallRest;
  programArguments: string[];
}): Promise<BellResult<RunResultDependencyProgram>> =>
{
  const namedRun = await loadNamedRun({
    context: params.context,
    packageName: params.packageName,
    name: params.name,
    call: params.call,
    programArguments: params.programArguments,
  });

  if (!namedRun.success)
  {
    return namedRun;
  }

  const dependencies = await loadInstalledDependencies(namedRun.value);

  if (!dependencies.success)
  {
    return dependencies;
  }

  const choice = chooseDependencyProgram({
    packageName: params.packageName,
    wantedName: params.name,
    call: params.call,
    dependencies: dependencies.value,
  });

  if (!choice.success)
  {
    return choice;
  }

  const { dependency } = choice.value;

  switch (choice.value.kind)
  {
    case 'found':
      return runDependencyProgram({ ...namedRun.value, program: choice.value });
    case 'faulty':
      return {
        success: false,
        error: buildFolderFaultsError({
          ...buildDependencySourcesTexts({
            name: dependency.name,
            version: dependency.version,
            command: namedRun.value.command,
          }),
          packageName: dependency.name,
          folders: [dependency.programs],
        }),
      };
  }
};

const formatPublishedCall = (context: CommandContext, name: string): string | null =>
{
  const argument = parsePackageArgument([name], commandCatalogue.x.usage);

  return argument.success
    ? formatPackageCall({ context: context, commandText: 'bell x', options: {}, ...argument.value })
    : null;
};

// Asks one source after the other and loads the next one only where none before it has the name, so a script needs
// rattlebell.json alone.
const runByName = async (params: {
  context: CommandContext;
  name: string;
  options: { release: boolean; target: string | null; };
  call: RunCallRest;
  programArguments: string[];
}): Promise<BellResult<RunResult>> =>
{
  const namedRun = await loadNamedRun({
    context: params.context,
    packageName: null,
    name: params.name,
    call: params.call,
    programArguments: params.programArguments,
  });

  if (!namedRun.success)
  {
    return namedRun;
  }

  const { folderPath, manifest } = namedRun.value.project;
  const scriptName = scriptNameSchema.safeParse(params.name);
  const scriptCommand = scriptName.success ? findOwnEntry(manifest.scripts, scriptName.data) : null;

  if (scriptName.success && scriptCommand !== null)
  {
    return runProjectScript({
      ...namedRun.value,
      script: { name: scriptName.data, command: scriptCommand },
      options: params.options,
    });
  }

  const folderPrograms = await loadFolderPrograms(folderPath);

  if (!folderPrograms.success)
  {
    return folderPrograms;
  }

  const { programNames, programs } = namePackagePrograms({
    packageName: manifest.name,
    rootFilePath: manifest.root,
    programs: folderPrograms.value,
  });
  const programName = programNames.find((candidate) => candidate === params.name);

  if (programName !== undefined)
  {
    return runStoredProgram({ ...namedRun.value, programName: programName });
  }

  const internalCrates = await loadFolderInternalCrates(folderPath, manifest.name);

  if (!internalCrates.success)
  {
    return internalCrates;
  }

  const folders = [internalCrates.value, programs];

  if (folders.some((entries) => entries.faults.length > 0))
  {
    return {
      success: false,
      error: buildFolderFaultsError({
        ...buildProjectSourcesTexts(namedRun.value.command.text),
        packageName: manifest.name,
        folders: folders,
      }),
    };
  }

  const dependencies = await loadInstalledDependencies(namedRun.value);

  if (!dependencies.success)
  {
    return dependencies;
  }

  const program = findDependencyProgram({
    wantedName: params.name,
    call: params.call,
    dependencies: dependencies.value,
  });

  if (!program.success)
  {
    return program;
  }

  if (program.value !== null)
  {
    return runDependencyProgram({ ...namedRun.value, program: program.value });
  }

  return {
    success: false,
    error: buildUnknownNameError({
      wantedName: params.name,
      call: params.call,
      scriptNames: Object.keys(manifest.scripts),
      programNames: programNames,
      dependencies: dependencies.value,
      publishedCallText: formatPublishedCall(params.context, params.name),
    }),
  };
};

export const runCommand: Command<'run', RunResult> = {
  run: async (input, context) =>
  {
    const command = parseBuildCommand('run', input.options);

    if (!command.success)
    {
      return command;
    }

    const call: RunCallRest = {
      variant: command.value,
      registry: findRegistryOption(context),
      hasProgramArguments: input.programArguments.length > 0,
    };
    const [name] = input.positionals;
    const { bin: programText, package: packageText } = input.options;

    if (name === undefined)
    {
      if (packageText !== null)
      {
        return {
          success: false,
          error: buildPackageWithoutNameError({ packageText: packageText, programText: programText, call: call }),
        };
      }

      return runChosenProgram({
        context: context,
        command: command.value,
        wantedName: programText,
        programArguments: input.programArguments,
      });
    }

    if (programText !== null)
    {
      return {
        success: false,
        error: buildNameBesideProgramError({
          name: name,
          programText: programText,
          packageText: packageText,
          call: call,
        }),
      };
    }

    if (packageText !== null)
    {
      const packageName = parsePackageNameArgument([packageText], commandCatalogue.run.usage);

      return packageName.success
        ? runPackageProgram({
          context: context,
          packageName: packageName.value,
          name: name,
          call: call,
          programArguments: input.programArguments,
        })
        : packageName;
    }

    return runByName({
      context: context,
      name: name,
      options: input.options,
      call: call,
      programArguments: input.programArguments,
    });
  },
  // Stdout is the one of the script or the program.
  blocks: () => [],
  exitStatus: (result) => result.exitStatus,
};
