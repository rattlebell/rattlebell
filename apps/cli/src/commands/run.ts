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
import { listProgramNames, namePackagePrograms } from '@rattlebell/proof-system/proof-project';

import { loadFolderPrograms, loadInstalledCrates } from '../lib/crate-manifests.ts';
import { formatPackageCall, parsePackageArgument } from '../lib/package-arguments.ts';
import { loadProject } from '../lib/project.ts';
import { listRegistryOptionWords } from '../lib/registry.ts';
import { buildNamedRunCommand, parseBuildCommand, toBuildCall } from '../resolve/build-command.ts';
import { chooseProgram } from '../resolve/program-choice.ts';
import { buildInstalledProofProject } from '../resolve/proof-project.ts';
import { buildUnknownNameError, findScriptOptionError, parseRunRequest } from '../resolve/run-choice.ts';
import { findScriptChainError, parseRunningScripts, RUNNING_SCRIPTS_VARIABLE } from '../resolve/running-scripts.ts';
import { runBuiltProgram } from '../toolchain/program-run.ts';
import { buildOpenedProject, buildProjectSourcesTexts, buildRejectedSourcesError } from '../toolchain/project-build.ts';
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

const buildAndStartProgram = async (params: {
  context: CommandContext;
  command: BuildCommand;
  opened: OpenedBuildRun;
  programName: ProgramName;
  programArguments: string[];
}): Promise<BellResult<RunResultProgram>> =>
{
  const { context, command, opened, programName } = params;
  const build = await buildOpenedProject({ opened: opened, context: context, command: command });

  if (!build.success)
  {
    return build;
  }

  const program = build.value.programs.find((entry) => entry.name === programName);

  if (program === undefined)
  {
    throw new Error(`The build left no program ${programName}.`);
  }

  const end = await runBuiltProgram({
    context: context,
    commandText: command.text,
    route: opened.programRoute,
    project: { folderPath: opened.project.folderPath, name: opened.project.manifest.name },
    target: command.target,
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
      name: programName,
      mode: command.mode,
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
  const { context, command } = params;
  const opened = await openBuildRun({ context: context, commandText: command.text, target: command.target });

  if (!opened.success)
  {
    return opened;
  }

  const { project, run } = opened.value;
  const programName = chooseProjectProgram({
    packageName: project.manifest.name,
    programNames: listProgramNames(run.project),
    wantedName: params.wantedName,
    variant: command,
  });

  if (programName.success)
  {
    return buildAndStartProgram({
      context: context,
      command: command,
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
  const build = await buildOpenedProject({ opened: opened.value, context: context, command: command });

  return build.success ? programName : build;
};

type NamedRun = {
  context: CommandContext;
  project: Project;
  // Names the call by its name.
  command: BuildCommand;
  call: RunCallRest;
};

const runProjectScript = async (
  params: NamedRun & {
    script: { name: ScriptName; command: string; };
    options: { release: boolean; target: string | null; };
  },
): Promise<BellResult<RunResultScript>> =>
{
  const { context, project, script } = params;
  const optionError = findScriptOptionError({ name: script.name, options: params.options, call: params.call });

  if (optionError !== null)
  {
    return { success: false, error: optionError };
  }

  const outerScripts = parseRunningScripts(context.env[RUNNING_SCRIPTS_VARIABLE] ?? null);
  const runningScript: RunningScript = { projectFolderPath: project.folderPath, name: script.name };
  const chainError = findScriptChainError(outerScripts, runningScript);

  if (chainError !== null)
  {
    return { success: false, error: chainError };
  }

  const end: BellResult<UnboundedProcessEnd> = await runScript({
    context: context,
    projectFolderPath: project.folderPath,
    commandText: params.command.text,
    command: script.command,
    programArguments: params.call.programArguments,
    runningScripts: [...outerScripts, runningScript],
  });

  return end.success
    ? { success: true, value: { kind: 'script', name: script.name, exitStatus: processEndToExitStatus(end.value) } }
    : end;
};

const runStoredProgram = async (
  params: NamedRun & { programName: ProgramName; },
): Promise<BellResult<RunResultProgram>> =>
{
  const { context, command } = params;
  const installed = await loadInstalledCrates(params.project.folderPath, command.text);

  if (!installed.success)
  {
    return installed;
  }

  const proofProject = buildInstalledProofProject(installed.value, command.text);

  if (!proofProject.success)
  {
    return proofProject;
  }

  const opened = await openStoredBuildRun({
    context: context,
    commandText: command.text,
    target: command.target,
    files: installed.value,
    proofProject: proofProject.value,
  });

  return opened.success
    ? buildAndStartProgram({
      context: context,
      command: command,
      opened: opened.value,
      programName: params.programName,
      programArguments: params.call.programArguments,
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
}): Promise<BellResult<RunResult>> =>
{
  const { context, name, call } = params;
  const project = await loadProject(context.cwd);

  if (!project.success)
  {
    return project;
  }

  const { folderPath, manifest } = project.value;
  const command = buildNamedRunCommand(call.variant, [name]);
  const namedRun: NamedRun = { context: context, project: project.value, command: command, call: call };
  const scriptCommand = findOwnEntry(manifest.scripts, name);

  if (scriptCommand !== null)
  {
    return runProjectScript({
      ...namedRun,
      script: { name: scriptNameSchema.parse(name), command: scriptCommand },
      options: params.options,
    });
  }

  const folderPrograms = await loadFolderPrograms(folderPath);

  if (!folderPrograms.success)
  {
    return folderPrograms;
  }

  const { programNames, programs } = namePackagePrograms({ manifest: manifest, programs: folderPrograms.value });
  const programName = programNames.find((candidate) => candidate === name);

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
        errors: programs.faults.map((fault) =>
        {
          return { crateName: manifest.name, message: fault, place: null };
        }),
      }),
    };
  }

  return {
    success: false,
    error: buildUnknownNameError({
      wantedName: name,
      variant: call.variant,
      scriptNames: Object.keys(manifest.scripts).map((scriptName) => scriptNameSchema.parse(scriptName)),
      programNames: programNames,
      publishedCallText: formatPublishedCall(context, name),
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
      programArguments: input.programArguments,
    };
    const request = parseRunRequest({ positionals: input.positionals, programText: input.options.bin, call: call });

    if (!request.success)
    {
      return request;
    }

    switch (request.value.kind)
    {
      case 'named':
        return runByName({ context: context, name: request.value.name, options: input.options, call: call });
      case 'own-program':
        return runChosenProgram({
          context: context,
          command: command.value,
          wantedName: request.value.programText,
          programArguments: input.programArguments,
        });
      case 'default':
        return runChosenProgram({
          context: context,
          command: command.value,
          wantedName: null,
          programArguments: input.programArguments,
        });
    }
  },
  // Stdout is the one of the script or the program.
  blocks: () => [],
  exitStatus: (result) => result.exitStatus,
};
