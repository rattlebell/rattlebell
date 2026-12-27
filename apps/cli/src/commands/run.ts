import type { UnboundedProcessEnd } from '@rattlebell/child-process/foreground-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName, ProgramName, ScriptName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { BuildMode } from '@rattlebell/proof-system/proof-system';

import type { Command, CommandContext } from '../command.ts';
import type { InstalledCrates } from '../lib/crate-manifests.ts';
import type { Project } from '../lib/project.ts';
import type { BuildCommand, BuildVariant } from '../resolve/build-command.ts';
import type { DependencyProgram, DependencyPrograms } from '../resolve/dependency-programs.ts';
import type { RunCallRest } from '../resolve/run-choice.ts';
import type { RunningScript } from '../resolve/running-scripts.ts';
import type { BuildSubject } from '../toolchain/project-build.ts';
import type { OpenedBuildRun } from '../toolchain/project-run.ts';

import { processEndToExitStatus } from '@rattlebell/child-process/foreground-process';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { collectEachResult } from '@rattlebell/contract/errors';
import { getDirectDependencies } from '@rattlebell/contract/manifest';
import { findOwnEntry, formatPackageDisplayName, listPackageNames, scriptNameSchema } from '@rattlebell/contract/names';
import { listProgramErrors, listProgramNames, namePackagePrograms } from '@rattlebell/proof-system/proof-project';

import { loadFolderPrograms } from '../lib/crate-manifests.ts';
import { formatPackageCall, parsePackageArgument, parsePackageNameArgument } from '../lib/package-arguments.ts';
import { loadProject } from '../lib/project.ts';
import { listRegistryOptionWords } from '../lib/registry.ts';
import { buildNamedRunCommand, parseBuildCommand, toBuildCall } from '../resolve/build-command.ts';
import { buildCrateLinkFolderPath } from '../resolve/crate-links.ts';
import {
  buildNoDependencyError,
  chooseDependencyProgram,
  findDependencyProgram,
  formatDependencyProgramNotice,
  listDirectDependencyManifests,
  nameDependencyPrograms,
} from '../resolve/dependency-programs.ts';
import { chooseProgram } from '../resolve/program-choice.ts';
import {
  buildNameBesideProgramError,
  buildPackageWithoutNameError,
  buildUnknownNameError,
  findScriptOptionError,
} from '../resolve/run-choice.ts';
import { findScriptChainError, parseRunningScripts, RUNNING_SCRIPTS_VARIABLE } from '../resolve/running-scripts.ts';
import { runBuiltProgram } from '../toolchain/program-run.ts';
import { isStartInterruptShared } from '../toolchain/program-start.ts';
import {
  buildDependencySourcesTexts,
  buildDependencySubject,
  buildOpenedProject,
  buildProjectSourcesTexts,
  buildProjectSubject,
  buildRejectedSourcesError,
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
    unknownNameCode: 'invalid-request',
  });
};

const runOpenedProgram = async (params: {
  context: CommandContext;
  command: BuildCommand;
  opened: OpenedBuildRun;
  // Whose program it is.
  subject: BuildSubject;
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
    subject: params.subject,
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
    project: { folderPath: params.opened.project.folderPath, name: params.subject.packageName },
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
  const run = await runOpenedProgram({
    ...params,
    subject: buildProjectSubject({ name: params.opened.project.manifest.name, command: params.command }),
    startNotice: null,
  });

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

  if (run.project.programs.faults.length === 0)
  {
    return programName;
  }

  // A fault below bins/ can be why the program is missing, and the build names it.
  const build = await buildOpenedProject({
    opened: opened.value,
    context: params.context,
    command: params.command,
    subject: buildProjectSubject({ name: project.manifest.name, command: params.command }),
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

const hasDirectDependencies = (manifest: ProjectManifest): boolean =>
{
  return listPackageNames(getDirectDependencies(manifest)).length > 0;
};

type InstalledDependencies = {
  installed: InstalledCrates;
  // Every direct one.
  dependencies: DependencyPrograms[];
};

// Refuses a stale install before any name is searched, also where the lockfile lacks a dependency.
const loadInstalledDependencies = async (params: NamedRun): Promise<BellResult<InstalledDependencies>> =>
{
  const runProject = await loadInstalledRunProject(params.context.cwd, params.command.text);

  if (!runProject.success)
  {
    return runProject;
  }

  const { installed } = runProject.value;
  const dependencies = await collectEachResult(
    listDirectDependencyManifests(installed),
    async (manifest): Promise<BellResult<DependencyPrograms>> =>
    {
      const programs = await loadFolderPrograms(
        buildCrateLinkFolderPath(installed.project.folderPath, manifest.name),
      );

      return programs.success
        ? { success: true, value: nameDependencyPrograms(manifest, programs.value) }
        : programs;
    },
  );

  return dependencies.success
    ? { success: true, value: { installed: installed, dependencies: dependencies.value } }
    : dependencies;
};

const runDependencyProgram = async (
  params: NamedRun & { installed: InstalledCrates; program: DependencyProgram; },
): Promise<BellResult<RunResultDependencyProgram>> =>
{
  const { dependency, programName } = params.program;
  const opened = await openStoredDependencyRun({
    context: params.context,
    commandText: params.command.text,
    target: params.command.target,
    installed: params.installed,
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
    subject: buildDependencySubject({
      name: dependency.name,
      version: dependency.version,
      command: params.command,
    }),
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
  const project = await loadProject(params.context.cwd);

  if (!project.success)
  {
    return project;
  }

  if (!hasDirectDependencies(project.value.manifest))
  {
    return {
      success: false,
      error: buildNoDependencyError({ packageName: params.packageName, call: params.call, dependencies: [] }),
    };
  }

  const command = buildNamedRunCommand(params.call.variant, [
    '--package',
    formatPackageDisplayName(params.packageName),
    params.name,
  ]);
  const namedRun: NamedRun = {
    context: params.context,
    project: project.value,
    command: command,
    call: params.call,
    programArguments: params.programArguments,
  };
  const loaded = await loadInstalledDependencies(namedRun);

  if (!loaded.success)
  {
    return loaded;
  }

  const choice = chooseDependencyProgram({
    packageName: params.packageName,
    wantedName: params.name,
    call: params.call,
    dependencies: loaded.value.dependencies,
  });

  if (!choice.success)
  {
    return choice;
  }

  const { dependency } = choice.value;

  switch (choice.value.kind)
  {
    case 'found':
      return runDependencyProgram({ ...namedRun, installed: loaded.value.installed, program: choice.value });
    case 'faulty':
      return {
        success: false,
        error: buildRejectedSourcesError({
          ...buildDependencySourcesTexts({ name: dependency.name, version: dependency.version, command: command }),
          errors: listProgramErrors(dependency.name, { found: [], faults: dependency.faults }),
        }),
      };
  }
};

const formatPublishedCall = (context: CommandContext, name: string): string | null =>
{
  const argument = parsePackageArgument([name], commandCatalogue.x.usage);

  return argument.success
    ? formatPackageCall({ context: context, commandText: 'bell x', optionWords: [], ...argument.value })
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
  const project = await loadProject(params.context.cwd);

  if (!project.success)
  {
    return project;
  }

  const { folderPath, manifest } = project.value;
  const command = buildNamedRunCommand(params.call.variant, [params.name]);
  const namedRun: NamedRun = {
    context: params.context,
    project: project.value,
    command: command,
    call: params.call,
    programArguments: params.programArguments,
  };
  const scriptName = scriptNameSchema.safeParse(params.name);
  const scriptCommand = scriptName.success ? findOwnEntry(manifest.scripts, scriptName.data) : null;

  if (scriptName.success && scriptCommand !== null)
  {
    return runProjectScript({
      ...namedRun,
      script: { name: scriptName.data, command: scriptCommand },
      options: params.options,
    });
  }

  const folderPrograms = await loadFolderPrograms(folderPath);

  if (!folderPrograms.success)
  {
    return folderPrograms;
  }

  const { programNames, programs } = namePackagePrograms({ manifest: manifest, programs: folderPrograms.value });
  const programName = programNames.find((candidate) => candidate === params.name);

  if (programName !== undefined)
  {
    return runStoredProgram({ ...namedRun, programName: programName });
  }

  if (programs.faults.length > 0)
  {
    return {
      success: false,
      error: buildRejectedSourcesError({
        ...buildProjectSourcesTexts(command),
        errors: listProgramErrors(manifest.name, programs),
      }),
    };
  }

  const buildUnknownError = (dependencies: DependencyPrograms[]): BellError =>
  {
    return buildUnknownNameError({
      wantedName: params.name,
      call: params.call,
      scriptNames: Object.keys(manifest.scripts),
      programNames: programNames,
      dependencies: dependencies,
      publishedCallText: formatPublishedCall(params.context, params.name),
    });
  };

  if (!hasDirectDependencies(manifest))
  {
    return { success: false, error: buildUnknownError([]) };
  }

  const loaded = await loadInstalledDependencies(namedRun);

  if (!loaded.success)
  {
    return loaded;
  }

  const { installed, dependencies } = loaded.value;
  const program = findDependencyProgram({
    wantedName: params.name,
    call: params.call,
    dependencies: dependencies,
  });

  if (!program.success)
  {
    return program;
  }

  return program.value === null
    ? { success: false, error: buildUnknownError(dependencies) }
    : runDependencyProgram({ ...namedRun, installed: installed, program: program.value });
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
      registryOptionWords: listRegistryOptionWords(context),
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
