import type { ProofSystemIdentity } from '@rattlebell/contract/checks';
import type { BellError, BellResult, Result } from '@rattlebell/contract/errors';
import type { FunctionStrength } from '@rattlebell/contract/strength-command';
import type { Integrity, Version } from '@rattlebell/contract/versions';

import type { CheckRun } from './cargo-rattle/check-report.ts';
import type {
  ToolReportReader,
  ToolReportRun,
  ToolRunEnd,
  ToolRunEndFinished,
} from './cargo-rattle/diagnostic-lines.ts';
import type { CrateRootFile } from './cargo-rattle/lint-steps.ts';
import type { CheckedLogic } from './cargo-rattle/proof-kit.ts';
import type { ToolTestTarget } from './cargo-rattle/test-report.ts';
import type { ToolFolders, ToolPath } from './cargo-rattle/tool-places.ts';
import type { ToolCrate, ToolCrateProgram, ToolProject } from './cargo-rattle/tool-project.ts';
import type { RunBound, ToolHost, ToolRun } from './cargo-rattle/tool-run.ts';
import type {
  BuildMode,
  BuildOutcome,
  BuildRun,
  BuiltCrate,
  BuiltProgram,
  CheckProofRun,
  ContractsOutcome,
  CrateAnswer,
  CrateFunctionsOutcome,
  DetailedProofOutcome,
  FunctionsOutcome,
  InstalledProofToolchain,
  LintOutcome,
  ProjectRun,
  ProjectRunTimedOut,
  ProjectRunUnanswered,
  ProofOutcome,
  ProofRun,
  ProofSystem,
  RunFolders,
  SourceError,
  SourceLint,
  SourcesRejected,
  StrengthOutcome,
  StrengthRun,
  TakenCrate,
  TestAnswer,
  TestOutcome,
  TestRun,
  TestShard,
} from './proof-system.ts';

import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { formatChildProcessOutcome } from '@rattlebell/child-process/child-process';
import { stopSignals } from '@rattlebell/child-process/interrupt';
import { compareVersions, versionSchema } from '@rattlebell/contract/versions';

import {
  readBuildRefusal,
  readCheckOutcome,
  readStrengthRejection,
  readTestRefusal,
  toSourcesRejected,
} from './cargo-rattle/build-answer.ts';
import {
  buildBuiltCrateError,
  buildTakeOrders,
  CRATE_TAKING_TOOL_FILE_NAME,
  crateTakingToolIntegrity,
  findNamedCrateFault,
  TAKE_ORDERS_FILE_NAME,
} from './cargo-rattle/built-crates.ts';
import { buildCheckReportReader } from './cargo-rattle/check-report.ts';
import {
  addDocComments,
  buildContractsReportReader,
  listSourceFilePaths,
  readContractsOutcome,
} from './cargo-rattle/contracts-report.ts';
import {
  buildRejectedCrateAnswers,
  findUnsupportedCrateAnswers,
  readProofAnswers,
  toCheckAnswer,
} from './cargo-rattle/crate-answers.ts';
import { listCrateInterfaces } from './cargo-rattle/crate-interfaces.ts';
import { NO_MORE_TEXT } from './cargo-rattle/diagnostic-lines.ts';
import { formatSources } from './cargo-rattle/format-sources.ts';
import {
  buildFunctionsReportReader,
  readCrateFunctionsOutcome,
  readFunctionsOutcome,
} from './cargo-rattle/function-report.ts';
import { buildLintReportReader, lintSteps, readStepLints } from './cargo-rattle/lint-steps.ts';
import { buildOutsideCauseError } from './cargo-rattle/outside-cause-error.ts';
import { findFunctionCounts, isRoutineLine } from './cargo-rattle/printed-lines.ts';
import {
  attemptReadTolerating,
  loadRecipeText,
  loadSourceTexts,
  loadToolText,
  writeBuiltCrates,
  writeToolProject,
} from './cargo-rattle/project-folder.ts';
import { buildRejectedFindings, unknownFindings } from './cargo-rattle/proof-findings.ts';
import { getProofKitPath, getRecipePath, parseCheckedLogic } from './cargo-rattle/proof-kit.ts';
import {
  MADE_CRATES_PATH,
  parseProofRecord,
  PROOF_RECORD_PATH,
  PROVED_PROGRAMS_PATH,
} from './cargo-rattle/proof-record.ts';
import { buildProveReportReader, lacksIncludedFile } from './cargo-rattle/prove-report.ts';
import { keepOwnStrengthMarks } from './cargo-rattle/strength-marks.ts';
import { readStrengthEntry } from './cargo-rattle/strength-report.ts';
import { readTestList } from './cargo-rattle/test-list.ts';
import { listToolTestTargets, readDocTestReport, readTestReport, selectTestShard } from './cargo-rattle/test-report.ts';
import { getToolFolders, getToolPlaces, joinToolPath } from './cargo-rattle/tool-places.ts';
import {
  buildProofToolProject,
  buildRootToolProject,
  buildTestToolProject,
  buildToolProject,
  correctProvingLine,
  listPackagePrograms,
  listProjectErrors,
  listRootSourceCrates,
  listUnlinkedLibraryNames,
} from './cargo-rattle/tool-project.ts';
import {
  buildRunHost,
  buildToolchainError,
  isToolInterrupted,
  runCompiler,
  runReportingTool,
  runTool,
  startRunBound,
} from './cargo-rattle/tool-run.ts';
import { buildCrateClosures } from './crate/graph.ts';

export type { StartTool, ToolHost } from './cargo-rattle/tool-run.ts';
export { isIllegalInstructionLine, startNativeTool } from './cargo-rattle/tool-run.ts';

// The version 2 proves the programs below bins/ of a package with it, and the version 3 the internal crates below
// crates/, which each version before left out.
export const cargoRattleIdentity: ProofSystemIdentity = { name: 'cargo-rattle', methodVersion: 3 };

// The first compiler whose tool runs tests by itself. The one of an earlier release only starts Bazel for them.
export const cargoRattleFirstTestingVersion = versionSchema.parse('0.1.0-preview.4');

// The first tool with strength and its JSON answers.
export const cargoRattleFirstStrengthVersion = versionSchema.parse('0.1.0-preview.4');

// The folder below the work folder of a run where its proof leaves a folder with the files of each crate it made.
export const getMadeCratesFolderPath = (workFolderPath: string): string =>
{
  return join(getToolFolders(workFolderPath, join).targetFolderPath, MADE_CRATES_PATH);
};

// A compiler without a version counts as too old.
export const canCompilerRunTests = (compilerVersion: Version | null): boolean =>
{
  return compilerVersion !== null && compareVersions(compilerVersion, cargoRattleFirstTestingVersion) >= 0;
};

export const canCompilerMeasureStrength = (compilerVersion: Version | null): boolean =>
{
  return compilerVersion !== null && compareVersions(compilerVersion, cargoRattleFirstStrengthVersion) >= 0;
};

// The command is one of the tool or a step of the compiler, as a person starts it.
const buildToolError = (commandText: string, cause: string): BellError =>
{
  return buildOutsideCauseError({ code: 'build-failed', programText: commandText, cause: cause });
};

// The tool takes the proof kit from the folder of its compiler alone, and refuses a link to one.
const findProofKitError = async (toolchain: InstalledProofToolchain): Promise<BellError | null> =>
{
  const proofKitPath = getProofKitPath(toolchain.folderPath, join);
  const stats = await attemptReadTolerating({
    subject: 'the proof kit',
    path: proofKitPath,
    toleratedSystemCodes: ['ENOENT', 'ENOTDIR'],
    read: () => lstat(proofKitPath),
  });

  if (!stats.success)
  {
    return stats.error;
  }

  if (stats.value?.isDirectory() === true)
  {
    return null;
  }

  return {
    code: 'proof-kit-not-installed',
    message:
      `The toolchain in ${toolchain.folderPath} has no proof kit at ${proofKitPath}, where cargo-rattle reads it.`,
    fix: 'Unpack the proof kit of the toolchain into the folder of its compiler, then run the same command again.',
  };
};

type PreparedProject = {
  toolProject: ToolProject;
  // Of this machine.
  folders: ToolFolders;
  // For which the tool would read no crate.
  errors: SourceError[];
  proofInputDigest: Integrity;
};

const prepareProject = async (toolProject: ToolProject, run: RunFolders): Promise<BellResult<PreparedProject>> =>
{
  const folders = getToolFolders(run.workFolderPath, join);
  const written = await writeToolProject({
    toolProject: toolProject,
    folders: folders,
    basis: {
      compilerIntegrity: run.toolchain.integrities?.compilerIntegrity ?? null,
      proofSystem: cargoRattleIdentity,
    },
  });

  if (!written.success)
  {
    return written;
  }

  return {
    success: true,
    value: {
      toolProject: toolProject,
      folders: folders,
      errors: listProjectErrors({
        toolProject: toolProject,
        rootlessPackageNames: written.value.rootlessPackageNames,
      }),
      proofInputDigest: written.value.proofInputDigest,
    },
  };
};

type OpenedProjectReady = {
  kind: 'ready';
  prepared: PreparedProject;
};

// No command of the tool runs.
type OpenedProjectEnded = {
  kind: 'ended';
  result: BellResult<SourcesRejected>;
};

type OpenedProject = OpenedProjectReady | OpenedProjectEnded;

// Prepares the project of a run that answers the whole project at once, as a proof does not.
const openProject = async (toolProject: ToolProject, run: RunFolders): Promise<OpenedProject> =>
{
  const prepared = await prepareProject(toolProject, run);

  if (!prepared.success)
  {
    return { kind: 'ended', result: prepared };
  }

  const rejected = toSourcesRejected(prepared.value.errors);

  return rejected === null
    ? { kind: 'ready', prepared: prepared.value }
    : { kind: 'ended', result: { success: true, value: rejected } };
};

const reportToolLine = (run: Pick<ProjectRun, 'reportLine'>, line: string): void =>
{
  run.reportLine(line, isRoutineLine(line));
};

const findInterruptionError = (commandText: string, end: ToolRunEndFinished): BellError | null =>
{
  if (!isToolInterrupted(end))
  {
    return null;
  }

  if (end.kind === 'killed' && !stopSignals.some((signal) => signal === end.signal))
  {
    return buildToolError(commandText, `it ${formatChildProcessOutcome(end)}`);
  }

  return {
    code: 'build-failed',
    message: `${commandText} was interrupted. It ${formatChildProcessOutcome(end)}.`,
    fix: 'Run the command again when you are ready to continue.',
  };
};

// How a command that something stopped from outside ends the whole run; null for one that ended by itself.
const findRunStop = (commandText: string, end: ToolRunEnd): BellResult<ProjectRunTimedOut> | null =>
{
  if (end.kind === 'timed-out')
  {
    return { success: true, value: end };
  }

  const error = findInterruptionError(commandText, end);

  return error === null ? null : { success: false, error: error };
};

const CHECK_COMMAND_TEXT = 'cargo-rattle check';

// Whether the compiler takes the sources, which leaves the interface of each crate in the target folder.
const checkSources = async (params: {
  host: ToolHost;
  buildOptions?: string[];
  run: RunFolders;
  toolProject: ToolProject;
  bound: RunBound;
  reportLine: (line: string) => void;
}): Promise<BellResult<ToolRun & CheckRun>> =>
{
  return runReportingTool({
    host: params.host,
    run: params.run,
    toolArguments: ['check', ...(params.buildOptions ?? []), '--warnings', 'allow'],
    bound: params.bound,
    reportLine: params.reportLine,
    reader: buildCheckReportReader(params.toolProject),
  });
};

// For a check over a project another command refused: it says nothing to a person that command did not.
const ignoreToolLine = (): void =>
{};

// Runs check after a proof that could not read a file the code includes, over the project with the files a proof stops on,
// since the file can be one of them. It removes the record of the proof.
const checkIncludedFiles = async (params: {
  host: ToolHost;
  run: ProofRun;
  bound: RunBound;
}): Promise<BellResult<CheckRun>> =>
{
  const prepared = await prepareProject(buildToolProject(params.run.project), params.run);

  if (!prepared.success)
  {
    return prepared;
  }

  return checkSources({
    host: params.host,
    run: params.run,
    toolProject: prepared.value.toolProject,
    bound: params.bound,
    reportLine: ignoreToolLine,
  });
};

// Whether the tool of an installed toolchain can take built crates in place of proving them.
export const canTakeBuiltCrates = async (toolchainFolderPath: string): Promise<BellResult<boolean>> =>
{
  const toolPath = join(toolchainFolderPath, CRATE_TAKING_TOOL_FILE_NAME);
  const toolBytes = await attemptReadTolerating({
    subject: 'the tool',
    path: toolPath,
    toleratedSystemCodes: ['ENOENT'],
    read: () => readFile(toolPath),
  });

  if (!toolBytes.success)
  {
    return toolBytes;
  }

  return {
    success: true,
    value: toolBytes.value !== null && computeIntegrity(toolBytes.value) === crateTakingToolIntegrity,
  };
};

const NO_CRATE_TAKEN_LINE =
  'The cargo-rattle of this toolchain takes no built crate, so the proof makes each crate itself.';

// The path of the program that has the tool of the toolchain take built crates; null where there is none to take. Where
// the host names no program or the tool is not the known one, the run reports NO_CRATE_TAKEN_LINE first.
const findCrateTakerPath = async (params: {
  host: ToolHost;
  run: ProofRun;
  builtCrates: BuiltCrate[];
}): Promise<BellResult<string | null>> =>
{
  if (params.builtCrates.length === 0)
  {
    return { success: true, value: null };
  }

  if (params.host.crateTakerPath === null)
  {
    params.run.reportLine(NO_CRATE_TAKEN_LINE, false);

    return { success: true, value: null };
  }

  const isTaking = await canTakeBuiltCrates(params.run.toolchain.folderPath);

  if (!isTaking.success)
  {
    return isTaking;
  }

  if (!isTaking.value)
  {
    params.run.reportLine(NO_CRATE_TAKEN_LINE, false);

    return { success: true, value: null };
  }

  return { success: true, value: params.host.crateTakerPath };
};

// Hands the built crates over to the project, and answers what starts the tool over them.
const prepareCrateTaking = async (params: {
  host: ToolHost;
  run: ProofRun;
  builtCrates: BuiltCrate[];
  crateTakerPath: string;
  prepared: PreparedProject;
}): Promise<BellResult<string[]>> =>
{
  const nameFault = findNamedCrateFault(params.prepared.toolProject, params.builtCrates);

  if (nameFault !== null)
  {
    return { success: false, error: buildBuiltCrateError(nameFault) };
  }

  const { toolchainFolderPath, folders } = getToolPlaces(params.host, params.run);
  const written = await writeBuiltCrates({
    builtCrates: params.builtCrates,
    orders: buildTakeOrders({
      toolPath: joinToolPath(toolchainFolderPath, CRATE_TAKING_TOOL_FILE_NAME),
      builtCratesFolderPath: folders.builtCratesFolderPath,
      builtCrates: params.builtCrates,
    }),
    folders: params.prepared.folders,
  });

  return written.success
    ? {
      success: true,
      value: [params.crateTakerPath, joinToolPath(folders.builtCratesFolderPath, TAKE_ORDERS_FILE_NAME)],
    }
    : written;
};

type ProofRunOutcome = Omit<ProofOutcome, 'crates'> & DetailedProofOutcome;

const runProof = async (params: {
  host: ToolHost;
  run: ProofRun;
  options: string[];
  builtCrates: BuiltCrate[];
}): Promise<BellResult<ProofRunOutcome>> =>
{
  const bound = startRunBound(params.run.timeoutSeconds);
  const packages = params.run.project.crates;
  const unsupportedAnswers = findUnsupportedCrateAnswers(packages);

  if (unsupportedAnswers !== null)
  {
    return {
      success: true,
      value: {
        crates: unsupportedAnswers,
        programs: [],
        findings: unknownFindings,
        proofInputDigest: null,
        takenCrates: [],
      },
    };
  }

  const proofKitError = await findProofKitError(params.run.toolchain);

  if (proofKitError !== null)
  {
    return { success: false, error: proofKitError };
  }

  const crateTakerPath = await findCrateTakerPath(params);

  if (!crateTakerPath.success)
  {
    return crateTakerPath;
  }

  const handedCrates = crateTakerPath.value === null ? [] : params.builtCrates;
  const prepared = await prepareProject(buildProofToolProject(params.run.project), params.run);

  if (!prepared.success)
  {
    return prepared;
  }

  const { toolProject, folders, errors, proofInputDigest } = prepared.value;

  if (errors.length > 0)
  {
    return {
      success: true,
      value: {
        crates: buildRejectedCrateAnswers(packages, errors),
        programs: [],
        findings: buildRejectedFindings(errors),
        proofInputDigest: proofInputDigest,
        takenCrates: [],
      },
    };
  }

  const takingCommand = crateTakerPath.value === null
    ? null
    : await prepareCrateTaking({
      host: params.host,
      run: params.run,
      builtCrates: params.builtCrates,
      crateTakerPath: crateTakerPath.value,
      prepared: prepared.value,
    });

  if (takingCommand !== null && !takingCommand.success)
  {
    return takingCommand;
  }

  const proof = await runReportingTool({
    host: params.host,
    run: params.run,
    toolCommand: takingCommand?.value,
    toolArguments: ['prove', ...params.options],
    bound: bound,
    reportLine: (line) =>
    {
      reportToolLine(params.run, correctProvingLine(toolProject, line));
    },
    reader: buildProveReportReader(toolProject),
  });

  if (!proof.success)
  {
    return proof;
  }

  const recordText = await loadToolText({
    subject: 'the record of the proof',
    path: join(folders.targetFolderPath, PROOF_RECORD_PATH),
  });

  if (!recordText.success)
  {
    return recordText;
  }

  const check = lacksIncludedFile(proof.value.report)
    ? await checkIncludedFiles({ host: params.host, run: params.run, bound: bound })
    : null;

  if (check !== null && !check.success)
  {
    return check;
  }

  const answers = readProofAnswers({
    toolProject: toolProject,
    handedCrateNames: handedCrates.map((builtCrate) => builtCrate.name),
    end: proof.value.end,
    report: proof.value.report,
    check: check?.value ?? null,
    record: parseProofRecord(recordText.value),
    lastErrorLine: proof.value.errorLines.at(-1) ?? NO_MORE_TEXT,
  }, params.run.toolchain.integrities.compilerIntegrity);

  if (!answers.success)
  {
    return { success: false, error: buildToolchainError(answers.error) };
  }

  const programs = answers.value.programs.map(({ crateName, ...program }) =>
  {
    return { ...program, filePath: join(folders.targetFolderPath, PROVED_PROGRAMS_PATH, crateName) };
  });

  const takenCrates = handedCrates
    .filter((builtCrate) => proof.value.report.findings.takenCrateNames.includes(builtCrate.name))
    .map((builtCrate): TakenCrate => ({ name: builtCrate.name, version: builtCrate.version }));

  return {
    success: true,
    value: {
      ...answers.value,
      programs: programs,
      proofInputDigest: handedCrates.length === 0 ? proofInputDigest : null,
      takenCrates: takenCrates,
    },
  };
};

// Without the search of the tool for an unfolded spec, a hint that no answer holds and that takes time.
const NO_UNFOLD_OPTION = '--no-unfold';
// Without its search for the values that break a goal, which the answer of a check does not hold either.
const NO_VALUES_OPTION = '--no-values';

const proveProject = async (host: ToolHost, run: CheckProofRun): Promise<BellResult<ProofOutcome>> =>
{
  const outcome = await runProof({
    host: host,
    run: run,
    options: [NO_UNFOLD_OPTION, NO_VALUES_OPTION],
    builtCrates: run.builtCrates ?? [],
  });

  if (!outcome.success)
  {
    return outcome;
  }

  const crates = outcome.value.crates.map((crate): CrateAnswer =>
  {
    return { ...crate, answer: toCheckAnswer(crate.answer) };
  });

  return { success: true, value: { ...outcome.value, crates: crates } };
};

const proveProjectInDetail = async (host: ToolHost, run: ProofRun): Promise<BellResult<DetailedProofOutcome>> =>
{
  const outcome = await runProof({ host: host, run: run, options: [NO_UNFOLD_OPTION], builtCrates: [] });

  if (!outcome.success)
  {
    return outcome;
  }

  const { crates, proofInputDigest, truncatedErrors } = outcome.value;
  const detailed: DetailedProofOutcome = {
    crates: crates,
    proofInputDigest: proofInputDigest,
  };

  if (truncatedErrors !== undefined)
  {
    detailed.truncatedErrors = truncatedErrors;
  }

  return { success: true, value: detailed };
};

type ToolMode = {
  options: string[];
  // Below its target folder, of this mode alone, so the tool keeps what it compiled for each.
  programFolderName: string;
};

const toolModes: Record<BuildMode, ToolMode> = {
  development: { options: [], programFolderName: 'debug' },
  release: { options: ['--release'], programFolderName: 'release' },
};

type ToolCommand = {
  name: 'build' | 'check';
  options: string[];
};

// Select after assigning crate names to the whole project. A program called 2048, for instance, needs a different
// name for the tool and must keep it when built on its own.
const listBuildPrograms = (toolProject: ToolProject, run: BuildRun): ToolCrateProgram[] =>
{
  const programs = listPackagePrograms(toolProject);

  if (run.programNames === undefined)
  {
    return programs;
  }

  return run.programNames.map((name) =>
  {
    const program = programs.find((candidate) => candidate.programName === name);

    if (program === undefined)
    {
      throw new Error(`The project has no program ${name} to build.`);
    }

    return program;
  });
};

// Each selected program takes one invocation. A whole build for a Mac also takes one per program, and check for the
// libraries no program links, since the compiler there cannot build a library on its own.
const listBuildCommands = (params: {
  toolProject: ToolProject;
  // Those of listBuildPrograms.
  programs: ToolCrateProgram[];
  run: BuildRun;
}): ToolCommand[] =>
{
  const { options } = toolModes[params.run.mode];
  const isWholeBuild = params.run.programNames === undefined;

  const command = params.run.checkOnly === true ? 'check' : 'build';

  if (isWholeBuild && (command === 'check' || params.run.toolchain.compiler.target !== 'aarch64-darwin'))
  {
    return [{ name: command, options: options }];
  }

  const programBuilds = params.programs.map((crate): ToolCommand =>
  {
    return { name: command, options: [...options, '--bin', crate.name] };
  });

  return isWholeBuild && listUnlinkedLibraryNames(params.toolProject).length > 0
    ? [...programBuilds, { name: 'check', options: options }]
    : programBuilds;
};

const listBuiltPrograms = (programs: ToolCrateProgram[], folders: ToolFolders, mode: BuildMode): BuiltProgram[] =>
{
  const programFolderPath = join(folders.targetFolderPath, toolModes[mode].programFolderName);

  return programs.map((crate) =>
  {
    return { name: crate.programName, filePath: join(programFolderPath, crate.name) };
  });
};

// Check the sources after a command that prints its errors for a person alone.
const explainFailedBuild = async (params: {
  host: ToolHost;
  run: RunFolders;
  toolProject: ToolProject;
  bound: RunBound;
  // The one that did not end well.
  commandText: string;
  // A whole check could report an error from a different program before reaching the one that failed.
  buildOptions: string[];
  build: ToolRun;
}): Promise<BellResult<ProjectRunUnanswered>> =>
{
  const stop = findRunStop(params.commandText, params.build.end);

  if (stop !== null)
  {
    return stop;
  }

  const check = await checkSources({
    host: params.host,
    run: params.run,
    toolProject: params.toolProject,
    buildOptions: params.buildOptions,
    bound: params.bound,
    reportLine: ignoreToolLine,
  });

  if (!check.success)
  {
    return check;
  }

  const refusal = readBuildRefusal({
    toolProject: params.toolProject,
    buildErrorLines: params.build.errorLines,
    check: check.value,
  });

  return refusal.success
    ? refusal
    : { success: false, error: buildToolError(params.commandText, refusal.error) };
};

const buildProject = async (host: ToolHost, run: BuildRun): Promise<BellResult<BuildOutcome>> =>
{
  const bound = startRunBound(run.timeoutSeconds);
  const opened = await openProject(buildToolProject(run.project), run);

  if (opened.kind === 'ended')
  {
    return opened.result;
  }

  const { toolProject, folders } = opened.prepared;
  const programs = listBuildPrograms(toolProject, run);
  const commands = listBuildCommands({ toolProject: toolProject, programs: programs, run: run });
  const errorLines: string[] = [];

  for (const command of commands)
  {
    const build = await runTool({
      host: host,
      run: run,
      toolArguments: [command.name, ...command.options],
      bound: bound,
      reportLine: (line) => reportToolLine(run, line),
      takeOutputLine: (line) => reportToolLine(run, line),
    });

    if (!build.success)
    {
      return build;
    }

    const end = build.value.end;

    if (end.kind !== 'exited' || end.exitCode !== 0)
    {
      return explainFailedBuild({
        host: host,
        run: run,
        toolProject: toolProject,
        bound: bound,
        commandText: `cargo-rattle ${command.name}`,
        buildOptions: command.options,
        build: build.value,
      });
    }

    errorLines.push(...build.value.errorLines);
  }

  return {
    success: true,
    value: {
      kind: 'built',
      programs: run.checkOnly === true ? [] : listBuiltPrograms(programs, folders, run.mode),
      // Each command counts the functions of the crates it shares with the others anew, so several give no whole.
      functionCounts: commands.length === 1 ? findFunctionCounts(errorLines) : null,
    },
  };
};

const buildTooOldError = (compilerVersion: Version | null, first: Version, action: string): BellError =>
{
  const versionText = compilerVersion === null ? 'without a version' : compilerVersion;

  return {
    code: 'toolchain-too-old',
    message:
      `The toolchain of the project has the compiler ${versionText}, and only ${first} and newer ones ${action}.`,
    fix: `Use a toolchain of the version ${first} or a newer one, then run the same command again.`,
  };
};

const hasLibrary = (targets: ToolTestTarget[]): boolean =>
{
  return targets.some((target) => target.kind === 'lib');
};

const listTargetOptions = (targets: ToolTestTarget[]): string[] =>
{
  const namedTargets = targets.filter((target) => target.kind !== 'lib');

  return [
    // The option takes no name, and means every library of the package.
    ...(hasLibrary(targets) ? ['--lib'] : []),
    ...namedTargets.flatMap(({ kind, name }) => [`--${kind}`, name]),
  ];
};

// A command of the tool that runs or lists tests.
type TestCommand = {
  options: string[];
  trailingArguments: string[];
  targets: ToolTestTarget[] | 'documentation';
};

// When the run asks for both, test the functions first. The tool answers the examples in text alone.
const planTestCommands = (params: {
  toolProject: ToolProject;
  run: TestRun;
}): { commands: TestCommand[]; shard?: TestShard; } =>
{
  const jobs = params.run.jobs;
  const buildOptions = [
    ...(params.run.release === true ? toolModes.release.options : []),
    ...(jobs === undefined ? [] : ['--jobs', String(jobs)]),
  ];
  const filterArguments = params.run.nameFilter === null ? [] : [params.run.nameFilter];
  const listArguments = params.run.list ? ['--list'] : [];
  const documentationCommand: TestCommand = {
    options: [...buildOptions, '--doc', ...filterArguments],
    trailingArguments: listArguments,
    targets: 'documentation',
  };

  if (params.run.target?.kind === 'documentation')
  {
    if (!hasLibrary(listToolTestTargets(params.toolProject, null)))
    {
      throw new Error('The project has no library with examples to test.');
    }

    return { commands: [documentationCommand] };
  }

  const allTargets = listToolTestTargets(params.toolProject, params.run.target);
  // The tool cannot apply --exact, --ignored or --skip to examples. Leave the examples out before splitting.
  const includesExamples = params.run.target === null && hasLibrary(allTargets)
    && params.run.skipExamples !== true && !params.run.exact && params.run.ignored !== 'only'
    && params.run.skipFilters === undefined;
  const selected = params.run.shard === undefined
    ? null
    : selectTestShard(allTargets, includesExamples, params.run.shard);
  const targets = selected?.targets ?? allTargets;
  const targetOptions = params.run.target === null && selected === null ? [] : listTargetOptions(targets);
  const functionCommand: TestCommand = {
    options: [
      ...buildOptions,
      ...filterArguments,
      ...targetOptions,
      ...(params.run.failFast === true ? [] : ['--no-fail-fast']),
      ...(params.run.list ? [] : ['--json']),
      '--no-doc',
    ],
    trailingArguments: [
      ...(params.run.ignored === 'include' ? ['--include-ignored'] : []),
      ...(params.run.ignored === 'only' ? ['--ignored'] : []),
      ...(params.run.exact ? ['--exact'] : []),
      ...(params.run.skipFilters ?? []).flatMap((word) => ['--skip', word]),
      // --jobs limits the compiler and the doc tests. Test functions run in a separate pool.
      ...(jobs === undefined || params.run.list ? [] : ['--test-threads', String(jobs)]),
      ...listArguments,
    ],
    targets: targets,
  };

  // With no target flags the tool would run every function, even on an empty shard.
  const commands = targets.length === 0 ? [] : [functionCommand];

  if (selected?.includesExamples ?? includesExamples)
  {
    commands.push(documentationCommand);
  }

  return selected === null ? { commands: commands } : { commands: commands, shard: selected.shard };
};

type TestAnswersFound<TAnswer> = {
  kind: 'found';
  answers: TAnswer[];
};

type TestSession<TAnswer> = {
  host: ToolHost;
  run: TestRun;
  toolProject: ToolProject;
  // As the tool names it.
  projectFolderPath: ToolPath;
  // A failure in the test functions can also skip the separate command for the examples.
  stopAfter?: (answers: TAnswer[]) => boolean;
  // null where the command ended before the first test.
  readAnswers: (report: {
    targets: TestCommand['targets'];
    end: ToolRunEndFinished;
    outputLines: string[];
  }) => Result<TAnswer[] | null, string>;
};

const runTestCommand = async <TAnswer>(
  params: TestSession<TAnswer>,
  command: TestCommand,
): Promise<BellResult<TestAnswersFound<TAnswer> | SourcesRejected>> =>
{
  const outputLines: string[] = [];
  const test = await runTool({
    host: params.host,
    run: params.run,
    toolArguments: ['test', ...command.options],
    trailingArguments: command.trailingArguments,
    // Nobody but the person who waits knows how long a test may take.
    bound: null,
    reportLine: (line) => reportToolLine(params.run, line),
    takeOutputLine: (line) =>
    {
      outputLines.push(line);
    },
  });

  if (!test.success)
  {
    return test;
  }

  const { end, errorLines } = test.value;

  if (end.kind === 'timed-out')
  {
    throw new Error('A run of tests ended at a timeout, and it has none.');
  }

  const stop = findRunStop('cargo-rattle test', end);

  // Always an error here, since the timeout, the one stop that is an answer, threw above.
  if (stop !== null && !stop.success)
  {
    return stop;
  }

  const answers = params.readAnswers({ targets: command.targets, end: end, outputLines: outputLines });

  if (!answers.success)
  {
    return { success: false, error: buildToolError('cargo-rattle test', answers.error) };
  }

  if (answers.value !== null)
  {
    return { success: true, value: { kind: 'found', answers: answers.value } };
  }

  const refusal = readTestRefusal({
    toolProject: params.toolProject,
    projectFolderPath: params.projectFolderPath,
    errorLines: errorLines,
  });

  return refusal.success ? refusal : { success: false, error: buildToolError('cargo-rattle test', refusal.error) };
};

const runTestCommands = async <TAnswer>(
  params: TestSession<TAnswer>,
  finish: (answers: TAnswer[]) => Exclude<TestOutcome, SourcesRejected>,
): Promise<BellResult<TestOutcome>> =>
{
  const answers: TAnswer[] = [];
  const { commands, shard } = planTestCommands(params);

  for (const command of commands)
  {
    const tested = await runTestCommand(params, command);

    if (!tested.success)
    {
      return tested;
    }

    if (tested.value.kind === 'sources-rejected')
    {
      return { success: true, value: tested.value };
    }

    answers.push(...tested.value.answers);

    if (params.stopAfter?.(tested.value.answers) === true)
    {
      break;
    }
  }

  const outcome = finish(answers);

  return { success: true, value: shard === undefined ? outcome : { ...outcome, shard: shard } };
};

const testProject = async (host: ToolHost, run: TestRun): Promise<BellResult<TestOutcome>> =>
{
  const compilerVersion = run.toolchain.compiler.version;

  if (!canCompilerRunTests(compilerVersion))
  {
    return { success: false, error: buildTooOldError(compilerVersion, cargoRattleFirstTestingVersion, 'run tests') };
  }

  const opened = await openProject(buildTestToolProject(run.project, run.testFiles), run);

  if (opened.kind === 'ended')
  {
    return opened.result;
  }

  const { toolProject, proofInputDigest } = opened.prepared;
  const { projectFolderPath } = getToolPlaces(host, run).folders;
  const session = { host: host, run: run, toolProject: toolProject, projectFolderPath: projectFolderPath };

  if (run.list)
  {
    return runTestCommands({ ...session, readAnswers: readTestList }, (tests) => ({ kind: 'listed', tests: tests }));
  }

  return runTestCommands<TestAnswer>({
    ...session,
    stopAfter: (answers) => run.failFast === true && answers.some((answer) => answer.outcome === 'failed'),
    readAnswers: ({ targets, end, outputLines }) =>
    {
      return targets === 'documentation'
        ? readDocTestReport({
          toolProject: toolProject,
          projectFolderPath: projectFolderPath,
          compilerVersion: compilerVersion,
          end: end,
          outputLines: outputLines,
        })
        : readTestReport({
          toolProject: toolProject,
          targets: targets,
          end: end,
          lastOutputLine: outputLines.at(-1) ?? null,
        });
    },
  }, (tests) => ({ kind: 'tested', tests: tests, proofInputDigest: proofInputDigest }));
};

const loadListing = async <TFindings, TEnd, TOutcome>(params: {
  host: ToolHost;
  run: ProjectRun;
  buildReader: (toolProject: ToolProject) => ToolReportReader<TFindings, TEnd>;
  readOutcome: (listing: ToolReportRun<TFindings, TEnd>, prepared: PreparedProject) => Result<TOutcome, string>;
}): Promise<BellResult<TOutcome | SourcesRejected>> =>
{
  const bound = startRunBound(params.run.timeoutSeconds);
  const opened = await openProject(buildToolProject(params.run.project), params.run);

  if (opened.kind === 'ended')
  {
    return opened.result;
  }

  const listing = await runReportingTool({
    host: params.host,
    run: params.run,
    toolArguments: ['contracts', '--all'],
    bound: bound,
    reportLine: (line) => reportToolLine(params.run, line),
    reader: params.buildReader(opened.prepared.toolProject),
  });

  if (!listing.success)
  {
    return listing;
  }

  const outcome = params.readOutcome(listing.value, opened.prepared);

  return outcome.success
    ? outcome
    : { success: false, error: buildToolError('cargo-rattle contracts', outcome.error) };
};

const loadContracts = async (host: ToolHost, run: ProjectRun): Promise<BellResult<ContractsOutcome>> =>
{
  const outcome = await loadListing({
    host: host,
    run: run,
    buildReader: buildContractsReportReader,
    readOutcome: readContractsOutcome,
  });

  if (!outcome.success)
  {
    return outcome;
  }

  if (outcome.value.kind !== 'listed')
  {
    return { success: true, value: outcome.value };
  }

  const folders = getToolFolders(run.workFolderPath, join);
  const sourceTexts = await loadSourceTexts(folders, listSourceFilePaths(outcome.value));

  return sourceTexts.success
    ? { success: true, value: addDocComments(outcome.value, sourceTexts.value) }
    : sourceTexts;
};

const loadFunctions = async (host: ToolHost, run: ProjectRun): Promise<BellResult<FunctionsOutcome>> =>
{
  return loadListing({
    host: host,
    run: run,
    buildReader: buildFunctionsReportReader,
    readOutcome: (listing, prepared) => readFunctionsOutcome(listing, prepared.toolProject),
  });
};

const loadCrateFunctions = async (
  host: ToolHost,
  run: ProjectRun,
): Promise<BellResult<CrateFunctionsOutcome>> =>
{
  return loadListing({
    host: host,
    run: run,
    buildReader: buildFunctionsReportReader,
    readOutcome: readCrateFunctionsOutcome,
  });
};

const buildCrateRootFile = (crate: ToolCrate): CrateRootFile =>
{
  return { name: crate.name, rootFilePath: `${crate.toolFolderPath}/${crate.rootFilePath}` };
};

// The lints of every crate of the root, once a check left the interfaces of the crates they depend on in the target
// folder.
const lintCheckedSources = async (params: {
  host: ToolHost;
  run: ProofRun;
  toolProject: ToolProject;
  logic: CheckedLogic;
  bound: RunBound;
}): Promise<BellResult<LintOutcome>> =>
{
  const { toolchainFolderPath, folders } = getToolPlaces(params.host, params.run);
  const crates = listRootSourceCrates(params.toolProject);
  const closures = buildCrateClosures(params.toolProject.crates);
  const lints: SourceLint[] = [];

  for (const subject of ['contract', 'code'] as const)
  {
    const { commandText, buildArguments } = lintSteps[subject];

    for (const crate of crates)
    {
      const step = await runCompiler({
        host: params.host,
        run: params.run,
        bound: params.bound,
        compilerArguments: buildArguments({
          ...buildCrateRootFile(crate),
          cratesBelow: params.toolProject.crates
            .filter((entry) => entry.name !== crate.name && closures.get(crate.name)?.has(entry.name) === true)
            .map(buildCrateRootFile),
          outputPath: joinToolPath(folders.temporaryFolderPath, 'linted'),
          logic: params.logic,
          interfaces: listCrateInterfaces({
            toolchainFolderPath: toolchainFolderPath,
            targetFolderPath: folders.targetFolderPath,
            crate: crate,
          }),
        }),
        // The outcome holds what a line of a known form says, and no other line.
        reportLine: (line, isKnown) => params.run.reportLine(line, isKnown),
        reader: buildLintReportReader(params.toolProject, subject),
      });

      if (!step.success)
      {
        return step;
      }

      const stop = findRunStop(commandText, step.value.end);

      if (stop !== null)
      {
        return stop;
      }

      const stepLints = readStepLints(subject, step.value);

      if (!stepLints.success)
      {
        return { success: false, error: buildToolError(commandText, stepLints.error) };
      }

      if (stepLints.value.kind === 'sources-rejected')
      {
        return { success: true, value: stepLints.value };
      }

      lints.push(...stepLints.value.lints);
    }
  }

  return { success: true, value: { kind: 'linted', lints: lints } };
};

const lintProject = async (host: ToolHost, run: ProofRun): Promise<BellResult<LintOutcome>> =>
{
  const bound = startRunBound(run.timeoutSeconds);
  const proofKitError = await findProofKitError(run.toolchain);

  if (proofKitError !== null)
  {
    return { success: false, error: proofKitError };
  }

  const proofKitPath = getProofKitPath(run.toolchain.folderPath, join);
  const recipeText = await loadRecipeText(proofKitPath);

  if (!recipeText.success)
  {
    return recipeText;
  }

  const { toolchainFolderPath } = getToolPlaces(host, run);
  const logic = parseCheckedLogic(recipeText.value, getProofKitPath(toolchainFolderPath, joinToolPath));

  if (logic === null)
  {
    const cause = `its proof kit does not say in ${getRecipePath(proofKitPath, join)} what its logic is`;

    return { success: false, error: buildToolchainError(cause) };
  }

  const opened = await openProject(buildToolProject(run.project), run);

  if (opened.kind === 'ended')
  {
    return opened.result;
  }

  const check = await checkSources({
    host: host,
    run: run,
    toolProject: opened.prepared.toolProject,
    bound: bound,
    reportLine: (line) => reportToolLine(run, line),
  });

  if (!check.success)
  {
    return check;
  }

  const stop = findRunStop(CHECK_COMMAND_TEXT, check.value.end);

  if (stop !== null)
  {
    return stop;
  }

  const checkOutcome = readCheckOutcome(check.value);

  if (!checkOutcome.success)
  {
    return { success: false, error: buildToolError(CHECK_COMMAND_TEXT, checkOutcome.error) };
  }

  switch (checkOutcome.value.kind)
  {
    case 'passed':
      return lintCheckedSources({
        host: host,
        run: run,
        toolProject: opened.prepared.toolProject,
        logic: logic,
        bound: bound,
      });
    case 'without-verdict':
    {
      const lastErrorLine = check.value.errorLines.at(-1) ?? NO_MORE_TEXT;

      return { success: false, error: buildToolError(CHECK_COMMAND_TEXT, lastErrorLine) };
    }
    case 'sources-rejected':
    case 'timed-out':
      return { success: true, value: checkOutcome.value };
  }
};

// The tool emits a line per public function and no final count. Only a successful exit gives an answer.
const measureStrength = async (host: ToolHost, run: StrengthRun): Promise<BellResult<StrengthOutcome>> =>
{
  const compilerVersion = run.toolchain.compiler.version;

  if (!canCompilerMeasureStrength(compilerVersion))
  {
    return {
      success: false,
      error: buildTooOldError(compilerVersion, cargoRattleFirstStrengthVersion, 'check contract strength'),
    };
  }

  const bound = startRunBound(run.timeoutSeconds);
  const proofKitError = await findProofKitError(run.toolchain);

  if (proofKitError !== null)
  {
    return { success: false, error: proofKitError };
  }

  const project = buildRootToolProject(run.project);
  const opened = await openProject(project, run);

  if (opened.kind === 'ended')
  {
    return opened.result;
  }

  const command = 'cargo-rattle strength';
  const functions: FunctionStrength[] = [];
  let unreadable = false;
  const result = await runTool({
    host: host,
    run: run,
    toolArguments: ['strength', '--message-format', 'json', ...run.names.map((name) => `--function=${name}`)],
    bound: bound,
    reportLine: (line) => reportToolLine(run, line),
    takeOutputLine: (line) =>
    {
      const entry = readStrengthEntry(project, line);

      if (entry === null)
      {
        unreadable = true;
      }
      else
      {
        functions.push(entry);
      }
    },
  });

  if (!result.success)
  {
    return result;
  }

  const { end } = result.value;
  if (end.kind !== 'exited' || end.exitCode !== 0)
  {
    if (end.kind === 'exited')
    {
      const rejected = readStrengthRejection({
        toolProject: project,
        projectFolderPath: getToolPlaces(host, run).folders.projectFolderPath,
        errorLines: result.value.errorLines,
      });

      if (rejected !== null)
      {
        return { success: true, value: rejected };
      }
    }

    return explainFailedBuild({
      host: host,
      run: run,
      toolProject: project,
      bound: bound,
      commandText: command,
      buildOptions: [],
      build: result.value,
    });
  }

  if (unreadable)
  {
    return { success: false, error: buildToolError(command, 'it gave an unreadable answer about a function') };
  }

  const markedPaths = functions.flatMap((entry) => entry.markedLoose === null ? [] : [entry.place.path]);
  const sources = await loadSourceTexts(opened.prepared.folders, [...new Set(markedPaths)]);

  return sources.success
    ? { success: true, value: { kind: 'measured', functions: keepOwnStrengthMarks(functions, sources.value) } }
    : sources;
};

// The proof system of a release of the Rattle Foundation: the tool cargo-rattle, which stands beside its compiler in the
// folder of the toolchain.
export const createCargoRattle = (host: ToolHost): ProofSystem =>
{
  return {
    identity: cargoRattleIdentity,
    proveProject: (run) => proveProject(buildRunHost(host, run), run),
    proveProjectInDetail: (run) => proveProjectInDetail(buildRunHost(host, run), run),
    buildProject: (run) => buildProject(buildRunHost(host, run), run),
    testProject: (run) => testProject(buildRunHost(host, run), run),
    loadContracts: (run) => loadContracts(buildRunHost(host, run), run),
    loadFunctions: (run) => loadFunctions(buildRunHost(host, run), run),
    loadCrateFunctions: (run) => loadCrateFunctions(buildRunHost(host, run), run),
    formatSources: (run) => formatSources(host, run),
    lintProject: (run) => lintProject(buildRunHost(host, run), run),
    measureStrength: (run) => measureStrength(buildRunHost(host, run), run),
  };
};
