import type { UnboundedProcessEnd } from '@rattlebell/child-process/foreground-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName, ScriptName } from '@rattlebell/contract/names';
import type { BuildMode } from '@rattlebell/proof-system/proof-system';

import type { Command, CommandContext } from '../command.ts';
import type { Project } from '../lib/project.ts';
import type { BuildCommand, BuildVariant } from '../resolve/build-command.ts';
import type { RunCallRest } from '../resolve/run-choice.ts';
import type { RunningScript } from '../resolve/running-scripts.ts';
import type { OpenedBuildRun } from '../toolchain/project-run.ts';

import { processEndToExitStatus } from '@rattlebell/child-process/foreground-process';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { findOwnEntry, formatPackageDisplayName, scriptNameSchema } from '@rattlebell/contract/names';
import { listProgramErrors, listProgramNames, namePackagePrograms } from '@rattlebell/proof-system/proof-project';

import { loadFolderPrograms } from '../lib/crate-manifests.ts';
import { formatPackageCall, parsePackageArgument } from '../lib/package-arguments.ts';
import { loadProject } from '../lib/project.ts';
import { listRegistryOptionWords } from '../lib/registry.ts';
import { buildNamedRunCommand, parseBuildCommand, toBuildCall } from '../resolve/build-command.ts';
import { chooseProgram } from '../resolve/program-choice.ts';
import { buildNameBesideProgramError, buildUnknownNameError, findScriptOptionError } from '../resolve/run-choice.ts';
import { findScriptChainError, parseRunningScripts, RUNNING_SCRIPTS_VARIABLE } from '../resolve/running-scripts.ts';
import { runBuiltProgram } from '../toolchain/program-run.ts';
import { isStartInterruptShared } from '../toolchain/program-start.ts';
import {
  buildOpenedProject,
  buildProjectSourcesTexts,
  buildProjectSubject,
  buildRejectedSourcesError,
} from '../toolchain/project-build.ts';
import { openBuildRun, openStoredBuildRun } from '../toolchain/project-run.ts';
import { runScript } from '../toolchain/script-run.ts';

type RunResultScript = {
  kind: 'script';
  name: ScriptName;
  // Of the script: its exit code, or 128 plus the number of the signal that ended it.
  exitStatus: number;
};

type RunResultProgram = {
  kind: 'program';
  name: ProgramName;
  // Of the build before the run: release for bell run --release.
  mode: BuildMode;
  outputPath: string;
  // Of the program: its exit code, or 128 plus the number of the signal that ended it.
  exitStatus: number;
};

export type RunResult = RunResultScript | RunResultProgram;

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
  programName: ProgramName;
  programArguments: string[];
}): Promise<BellResult<RunResultProgram>> =>
{
  const build = await buildOpenedProject({
    opened: params.opened,
    context: params.context,
    command: params.command,
    subject: buildProjectSubject({ name: params.opened.project.manifest.name, command: params.command }),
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

  const end = await runBuiltProgram({
    context: params.context,
    commandText: params.command.text,
    route: params.opened.programRoute,
    project: { folderPath: params.opened.project.folderPath, name: params.opened.project.manifest.name },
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
      kind: 'program',
      name: params.programName,
      mode: params.command.mode,
      outputPath: program.path,
      exitStatus: processEndToExitStatus(end.value),
    },
  };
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
    return runOpenedProgram({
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
    ? runOpenedProgram({
      context: params.context,
      command: params.command,
      opened: opened.value,
      programName: params.programName,
      programArguments: params.programArguments,
    })
    : opened;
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

  return {
    success: false,
    error: buildUnknownNameError({
      wantedName: params.name,
      call: params.call,
      scriptNames: Object.keys(manifest.scripts),
      programNames: programNames,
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
      registryOptionWords: listRegistryOptionWords(context),
      hasProgramArguments: input.programArguments.length > 0,
    };
    const [name] = input.positionals;

    if (name === undefined)
    {
      return runChosenProgram({
        context: context,
        command: command.value,
        wantedName: input.options.bin,
        programArguments: input.programArguments,
      });
    }

    if (input.options.bin !== null)
    {
      return {
        success: false,
        error: buildNameBesideProgramError({ name: name, programText: input.options.bin, call: call }),
      };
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
