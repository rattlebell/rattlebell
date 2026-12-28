import type { ProofSystemIdentity } from '@rattlebell/contract/checks';
import type { BellError, BellResult, Result } from '@rattlebell/contract/errors';
import type { Integrity, Version } from '@rattlebell/contract/versions';

import type { CheckRun } from './cargo-rattle/check-report.ts';
import type { ToolRunEndFinished } from './cargo-rattle/diagnostic-lines.ts';
import type { ToolFolders } from './cargo-rattle/project-folder.ts';
import type { ToolTestTarget } from './cargo-rattle/test-report.ts';
import type { ToolProject } from './cargo-rattle/tool-project.ts';
import type { BuildToolHost, RunBound, ToolHost, ToolRun } from './cargo-rattle/tool-run.ts';
import type {
  BuildMode,
  BuildOutcome,
  BuildRun,
  BuiltProgram,
  ContractsOutcome,
  InstalledProofToolchain,
  InstalledToolchain,
  ProjectRun,
  ProjectRunTimedOut,
  ProofOutcome,
  ProofRun,
  ProofSystem,
  RunFolders,
  SourceError,
  SourcesRejected,
  TestAnswer,
  TestOutcome,
  TestRun,
} from './proof-system.ts';

import { lstat } from 'node:fs/promises';
import { join } from 'node:path';

import { formatChildProcessOutcome } from '@rattlebell/child-process/child-process';
import { compareVersions, versionSchema } from '@rattlebell/contract/versions';

import { readBuildRefusal, readTestRefusal, toSourcesRejected } from './cargo-rattle/build-answer.ts';
import { buildCheckReportReader } from './cargo-rattle/check-report.ts';
import { buildContractsReportReader, readContractsOutcome } from './cargo-rattle/contracts-report.ts';
import {
  buildRejectedCrateAnswers,
  findUnsupportedCrateAnswers,
  readProofAnswers,
} from './cargo-rattle/crate-answers.ts';
import { NO_MORE_TEXT } from './cargo-rattle/diagnostic-lines.ts';
import { formatSources } from './cargo-rattle/format-sources.ts';
import { buildOutsideCauseError } from './cargo-rattle/outside-cause-error.ts';
import { findFunctionCounts, isRoutineLine } from './cargo-rattle/printed-lines.ts';
import {
  attemptReadTolerating,
  getToolFolders,
  loadProofRecordText,
  PROOF_KIT_FOLDER_NAME,
  writeToolProject,
} from './cargo-rattle/project-folder.ts';
import { parseProofRecord, PROVED_PROGRAMS_PATH } from './cargo-rattle/proof-record.ts';
import { buildProveReportReader, lacksIncludedFile } from './cargo-rattle/prove-report.ts';
import { listToolTestTargets, readDocTestReport, readTestReport } from './cargo-rattle/test-report.ts';
import {
  buildProofToolProject,
  buildTestToolProject,
  buildToolProject,
  correctProvingLine,
  listLinkedPrograms,
  listProjectErrors,
} from './cargo-rattle/tool-project.ts';
import { isToolInterrupted, runReportingTool, runTool, startRunBound } from './cargo-rattle/tool-run.ts';

export type { StartTool, ToolHost } from './cargo-rattle/tool-run.ts';
export { isIllegalInstructionLine, startNativeTool } from './cargo-rattle/tool-run.ts';

// The version 2 proves the programs below bins/ of a package with it, which the version 1 left out.
export const cargoRattleIdentity: ProofSystemIdentity = { name: 'cargo-rattle', methodVersion: 2 };

// The first compiler whose tool runs tests by itself. The one of an earlier release only starts Bazel for them.
export const cargoRattleFirstTestingVersion = versionSchema.parse('0.1.0-preview.4');

// A compiler without a version counts as too old.
export const canCompilerRunTests = (compilerVersion: Version | null): boolean =>
{
  return compilerVersion !== null && compareVersions(compilerVersion, cargoRattleFirstTestingVersion) >= 0;
};

const buildToolchainError = (cause: string): BellError =>
{
  return {
    code: 'toolchain-not-installed',
    message: `The toolchain cannot answer: ${cause}.`,
    fix: 'Install the toolchain again, then run the same command again.',
  };
};

const buildToolError = (commandName: string, cause: string): BellError =>
{
  return buildOutsideCauseError({ code: 'build-failed', programText: `cargo-rattle ${commandName}`, cause: cause });
};

// The tool takes the proof kit from the folder of its compiler alone, and refuses a link to one.
const findProofKitError = async (toolchain: InstalledProofToolchain): Promise<BellError | null> =>
{
  const proofKitPath = join(toolchain.folderPath, PROOF_KIT_FOLDER_NAME);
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
  folders: ToolFolders;
  // For which the tool would read no crate.
  errors: SourceError[];
  proofInputDigest: Integrity;
};

const prepareProject = async (toolProject: ToolProject, run: RunFolders): Promise<BellResult<PreparedProject>> =>
{
  const folders = getToolFolders(run.workFolderPath);
  const written = await writeToolProject({
    toolProject: toolProject,
    folders: folders,
    basis: { compilerIntegrity: run.toolchain.integrities.compilerIntegrity, proofSystem: cargoRattleIdentity },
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
        rootlessCrateNames: written.value.rootlessCrateNames,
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

// Runs check over a project another command of the tool refused, for what that command does not say.
const checkSources = async (params: {
  host: ToolHost;
  toolchain: InstalledToolchain;
  prepared: PreparedProject;
  bound: RunBound;
}): Promise<BellResult<CheckRun>> =>
{
  return runReportingTool({
    host: params.host,
    toolchain: params.toolchain,
    folders: params.prepared.folders,
    toolArguments: ['check', '--warnings', 'allow'],
    bound: params.bound,
    reportLine: () =>
    {
      // It says nothing to a person the other command did not.
    },
    reader: buildCheckReportReader(params.prepared.toolProject),
  });
};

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
    toolchain: params.run.toolchain,
    prepared: prepared.value,
    bound: params.bound,
  });
};

const proveProject = async (host: ToolHost, run: ProofRun): Promise<BellResult<ProofOutcome>> =>
{
  const bound = startRunBound(run.timeoutSeconds);
  const crates = run.project.crates;
  const unsupportedAnswers = findUnsupportedCrateAnswers(crates);

  if (unsupportedAnswers !== null)
  {
    return { success: true, value: { crates: unsupportedAnswers, programs: [], proofInputDigest: null } };
  }

  const proofKitError = await findProofKitError(run.toolchain);

  if (proofKitError !== null)
  {
    return { success: false, error: proofKitError };
  }

  const prepared = await prepareProject(buildProofToolProject(run.project), run);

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
        crates: buildRejectedCrateAnswers(crates, errors),
        programs: [],
        proofInputDigest: proofInputDigest,
      },
    };
  }

  const proof = await runReportingTool({
    host: host,
    toolchain: run.toolchain,
    folders: folders,
    // Without its two searches for a hint, which no answer holds and which take time.
    toolArguments: ['prove', '--no-unfold', '--no-values'],
    bound: bound,
    reportLine: (line) =>
    {
      reportToolLine(run, correctProvingLine(toolProject, line));
    },
    reader: buildProveReportReader(toolProject),
  });

  if (!proof.success)
  {
    return proof;
  }

  const recordText = await loadProofRecordText(folders);

  if (!recordText.success)
  {
    return recordText;
  }

  const check = lacksIncludedFile(proof.value.report)
    ? await checkIncludedFiles({ host: host, run: run, bound: bound })
    : null;

  if (check !== null && !check.success)
  {
    return check;
  }

  const answers = readProofAnswers({
    toolProject: toolProject,
    end: proof.value.end,
    report: proof.value.report,
    check: check?.value ?? null,
    record: parseProofRecord(recordText.value),
    lastErrorLine: proof.value.errorLines.at(-1) ?? NO_MORE_TEXT,
  }, run.toolchain.integrities.compilerIntegrity);

  if (!answers.success)
  {
    return { success: false, error: buildToolchainError(answers.error) };
  }

  const programs = answers.value.programs.map(({ crateName, ...program }) =>
  {
    return { ...program, filePath: join(folders.targetFolderPath, PROVED_PROGRAMS_PATH, crateName) };
  });

  return {
    success: true,
    value: { crates: answers.value.crates, programs: programs, proofInputDigest: proofInputDigest },
  };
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

// The commands of the tool that build the project, one after the other. The compiler of a Mac makes a whole program at
// once: its tool refuses to build a library, takes one program per call, and compiles a library alone with check.
const listBuildCommands = (toolProject: ToolProject, run: BuildRun): ToolCommand[] =>
{
  const { options } = toolModes[run.mode];

  if (run.toolchain.compiler.target !== 'aarch64-darwin')
  {
    return [{ name: 'build', options: options }];
  }

  const programs = listLinkedPrograms(toolProject);

  return programs.length === 0
    ? [{ name: 'check', options: options }]
    : programs.map(({ crateName }) => ({ name: 'build', options: [...options, '--bin', crateName] }));
};

const listBuiltPrograms = (toolProject: ToolProject, folders: ToolFolders, mode: BuildMode): BuiltProgram[] =>
{
  const programFolderPath = join(folders.targetFolderPath, toolModes[mode].programFolderName);

  // A build puts no program above a library, so each has a name.
  return listLinkedPrograms(toolProject).flatMap(({ crateName, name }) =>
  {
    return name === null ? [] : [{ name: name, filePath: join(programFolderPath, crateName) }];
  });
};

// null where the command ended by itself, whatever its status says.
const findInterruptionError = (commandName: string, end: ToolRunEndFinished): BellError | null =>
{
  return isToolInterrupted(end) ? buildToolError(commandName, `it ${formatChildProcessOutcome(end)}`) : null;
};

// Why a command of a build did not end well: the errors of the sources, the timeout, or an error of the machine.
const explainFailedBuild = async (params: {
  host: ToolHost;
  run: ProjectRun;
  prepared: PreparedProject;
  bound: RunBound;
  commandName: string;
  build: ToolRun;
}): Promise<BellResult<SourcesRejected | ProjectRunTimedOut>> =>
{
  const { end, errorLines } = params.build;

  if (end.kind === 'timed-out')
  {
    return { success: true, value: end };
  }

  const interruptionError = findInterruptionError(params.commandName, end);

  if (interruptionError !== null)
  {
    return { success: false, error: interruptionError };
  }

  const check = await checkSources({
    host: params.host,
    toolchain: params.run.toolchain,
    prepared: params.prepared,
    bound: params.bound,
  });

  if (!check.success)
  {
    return check;
  }

  const refusal = readBuildRefusal({
    toolProject: params.prepared.toolProject,
    buildErrorLines: errorLines,
    check: check.value,
  });

  return refusal.success
    ? refusal
    : { success: false, error: buildToolError(params.commandName, refusal.error) };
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
  const commands = listBuildCommands(toolProject, run);
  const errorLines: string[] = [];

  for (const command of commands)
  {
    const build = await runTool({
      host: host,
      toolchain: run.toolchain,
      folders: folders,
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
        prepared: opened.prepared,
        bound: bound,
        commandName: command.name,
        build: build.value,
      });
    }

    errorLines.push(...build.value.errorLines);
  }

  return {
    success: true,
    value: {
      kind: 'built',
      programs: listBuiltPrograms(toolProject, folders, run.mode),
      // Each command counts the functions of the crates it shares with the others anew, so several give no whole.
      functionCounts: commands.length === 1 ? findFunctionCounts(errorLines) : null,
    },
  };
};

const buildTooOldError = (compilerVersion: Version | null): BellError =>
{
  const versionText = compilerVersion === null ? 'without a version' : compilerVersion;

  return {
    code: 'toolchain-too-old',
    message:
      `The toolchain of the project has the compiler ${versionText}, and only ${cargoRattleFirstTestingVersion} and newer ones run tests.`,
    fix:
      `Use a toolchain of the version ${cargoRattleFirstTestingVersion} or a newer one, then run the same command again.`,
  };
};

const listTargetOptions = (targets: ToolTestTarget[]): string[] =>
{
  return targets.flatMap(({ kind, name }) => kind === 'lib' ? ['--lib'] : [`--${kind}`, name]);
};

// A command of the tool that runs tests, with the reader of what it says.
type TestCommand = {
  options: string[];
  trailingArguments: string[];
  // null where the command ended before the first test.
  readAnswers: (end: ToolRunEndFinished, outputLines: string[]) => Result<TestAnswer[] | null, string>;
};

// The functions of the targets first. The examples in the docs of the library belong to none of the targets, and the
// tool answers them in text alone.
const listTestCommands = (prepared: PreparedProject, run: TestRun): TestCommand[] =>
{
  const { toolProject, folders } = prepared;
  const targets = listToolTestTargets(toolProject, run.target);
  const filterArguments = run.nameFilter === null ? [] : [run.nameFilter];
  const targetOptions = run.target === null ? [] : listTargetOptions(targets);
  const functionCommand: TestCommand = {
    options: [...filterArguments, ...targetOptions, '--no-fail-fast', '--json', '--no-doc'],
    trailingArguments: run.includesIgnored ? ['--include-ignored'] : [],
    readAnswers: (end, outputLines) =>
    {
      return readTestReport({
        toolProject: toolProject,
        targets: targets,
        end: end,
        lastOutputLine: outputLines.at(-1) ?? null,
      });
    },
  };

  if (run.target !== null || toolProject.rootCrate.kind === 'program')
  {
    return [functionCommand];
  }

  const documentationCommand: TestCommand = {
    options: ['--doc', ...filterArguments],
    trailingArguments: [],
    readAnswers: (end, outputLines) =>
    {
      return readDocTestReport({
        toolProject: toolProject,
        projectFolderPath: folders.projectFolderPath,
        compilerVersion: run.toolchain.compiler.version,
        end: end,
        outputLines: outputLines,
      });
    },
  };

  return [functionCommand, documentationCommand];
};

type TestAnswersFound = {
  kind: 'found';
  answers: TestAnswer[];
};

const runTestCommand = async (params: {
  host: ToolHost;
  run: TestRun;
  prepared: PreparedProject;
  command: TestCommand;
}): Promise<BellResult<TestAnswersFound | SourcesRejected>> =>
{
  const { toolProject, folders } = params.prepared;
  const outputLines: string[] = [];
  const test = await runTool({
    host: params.host,
    toolchain: params.run.toolchain,
    folders: folders,
    toolArguments: ['test', ...params.command.options],
    trailingArguments: params.command.trailingArguments,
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

  const interruptionError = findInterruptionError('test', end);

  if (interruptionError !== null)
  {
    return { success: false, error: interruptionError };
  }

  const answers = params.command.readAnswers(end, outputLines);

  if (!answers.success)
  {
    return { success: false, error: buildToolError('test', answers.error) };
  }

  if (answers.value !== null)
  {
    return { success: true, value: { kind: 'found', answers: answers.value } };
  }

  const refusal = readTestRefusal({
    toolProject: toolProject,
    projectFolderPath: folders.projectFolderPath,
    errorLines: errorLines,
  });

  return refusal.success ? refusal : { success: false, error: buildToolError('test', refusal.error) };
};

const testProject = async (host: ToolHost, run: TestRun): Promise<BellResult<TestOutcome>> =>
{
  const compilerVersion = run.toolchain.compiler.version;

  if (!canCompilerRunTests(compilerVersion))
  {
    return { success: false, error: buildTooOldError(compilerVersion) };
  }

  const opened = await openProject(buildTestToolProject(run.project, run.testFiles), run);

  if (opened.kind === 'ended')
  {
    return opened.result;
  }

  const { prepared } = opened;
  const answers: TestAnswer[] = [];

  for (const command of listTestCommands(prepared, run))
  {
    const tested = await runTestCommand({ host: host, run: run, prepared: prepared, command: command });

    if (!tested.success)
    {
      return tested;
    }

    if (tested.value.kind === 'sources-rejected')
    {
      return { success: true, value: tested.value };
    }

    answers.push(...tested.value.answers);
  }

  return { success: true, value: { kind: 'tested', tests: answers, proofInputDigest: prepared.proofInputDigest } };
};

const loadContracts = async (host: ToolHost, run: ProjectRun): Promise<BellResult<ContractsOutcome>> =>
{
  const bound = startRunBound(run.timeoutSeconds);
  const opened = await openProject(buildToolProject(run.project), run);

  if (opened.kind === 'ended')
  {
    return opened.result;
  }

  const contracts = await runReportingTool({
    host: host,
    toolchain: run.toolchain,
    folders: opened.prepared.folders,
    toolArguments: ['contracts', '--all'],
    bound: bound,
    reportLine: (line) => reportToolLine(run, line),
    reader: buildContractsReportReader(opened.prepared.toolProject),
  });

  if (!contracts.success)
  {
    return contracts;
  }

  const outcome = readContractsOutcome(contracts.value);

  if (!outcome.success)
  {
    return { success: false, error: buildToolError('contracts', outcome.error) };
  }

  return outcome;
};

// The proof system of a release of the Rattle Foundation: the tool cargo-rattle, which stands beside its compiler in the
// folder of the toolchain.
export const createCargoRattle = (buildHost: BuildToolHost): ProofSystem =>
{
  return {
    identity: cargoRattleIdentity,
    proveProject: (run) => proveProject(buildHost(run), run),
    buildProject: (run) => buildProject(buildHost(run), run),
    testProject: (run) => testProject(buildHost(run), run),
    loadContracts: (run) => loadContracts(buildHost(run), run),
    formatSources: (run) => formatSources(buildHost(run), run),
  };
};
