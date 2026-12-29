import type { ProofSystemIdentity } from '@rattlebell/contract/checks';
import type { BellError, BellResult, Result } from '@rattlebell/contract/errors';
import type { Integrity, Version } from '@rattlebell/contract/versions';

import type { CheckRun } from './cargo-rattle/check-report.ts';
import type { ToolRunEnd, ToolRunEndFinished } from './cargo-rattle/diagnostic-lines.ts';
import type { CrateRootFile } from './cargo-rattle/lint-steps.ts';
import type { ToolFolders } from './cargo-rattle/project-folder.ts';
import type { CheckedLogic } from './cargo-rattle/proof-kit.ts';
import type { ToolTestTarget } from './cargo-rattle/test-report.ts';
import type { ToolCrate, ToolProject } from './cargo-rattle/tool-project.ts';
import type { RunBound, ToolHost, ToolRun } from './cargo-rattle/tool-run.ts';
import type {
  BuildMode,
  BuildOutcome,
  BuildRun,
  BuiltProgram,
  ContractsOutcome,
  CrateAnswer,
  DetailedProofOutcome,
  FunctionsOutcome,
  InstalledProofToolchain,
  InstalledToolchain,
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
  TestAnswer,
  TestOutcome,
  TestRun,
} from './proof-system.ts';

import { lstat } from 'node:fs/promises';
import { join } from 'node:path';

import { formatChildProcessOutcome } from '@rattlebell/child-process/child-process';
import { compareVersions, versionSchema } from '@rattlebell/contract/versions';

import { readBuildRefusal, readCheckOutcome, readTestRefusal, toSourcesRejected } from './cargo-rattle/build-answer.ts';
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
import { buildFunctionsReportReader, readFunctionsOutcome } from './cargo-rattle/function-report.ts';
import { buildLintReportReader, lintSteps, readStepLints } from './cargo-rattle/lint-steps.ts';
import { buildOutsideCauseError } from './cargo-rattle/outside-cause-error.ts';
import { findFunctionCounts, isRoutineLine } from './cargo-rattle/printed-lines.ts';
import {
  attemptReadTolerating,
  getToolFolders,
  loadRecipeText,
  loadSourceTexts,
  loadToolText,
  writeToolProject,
} from './cargo-rattle/project-folder.ts';
import { buildRejectedFindings, unknownFindings } from './cargo-rattle/proof-findings.ts';
import { getProofKitPath, parseCheckedLogic } from './cargo-rattle/proof-kit.ts';
import { parseProofRecord, PROOF_RECORD_PATH, PROVED_PROGRAMS_PATH } from './cargo-rattle/proof-record.ts';
import { buildProveReportReader, lacksIncludedFile } from './cargo-rattle/prove-report.ts';
import { listToolTestTargets, readDocTestReport, readTestReport } from './cargo-rattle/test-report.ts';
import {
  buildProofToolProject,
  buildTestToolProject,
  buildToolProject,
  correctProvingLine,
  listLinkedPrograms,
  listProjectErrors,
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

// A compiler without a version counts as too old.
export const canCompilerRunTests = (compilerVersion: Version | null): boolean =>
{
  return compilerVersion !== null && compareVersions(compilerVersion, cargoRattleFirstTestingVersion) >= 0;
};

// The command is one of the tool or a step of the compiler, as a person starts it.
const buildToolError = (commandText: string, cause: string): BellError =>
{
  return buildOutsideCauseError({ code: 'build-failed', programText: commandText, cause: cause });
};

// The tool takes the proof kit from the folder of its compiler alone, and refuses a link to one.
const findProofKitError = async (toolchain: InstalledProofToolchain): Promise<BellError | null> =>
{
  const proofKitPath = getProofKitPath(toolchain.folderPath);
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

// How a command that something stopped from outside ends the whole run; null for one that ended by itself.
const findRunStop = (commandText: string, end: ToolRunEnd): BellResult<ProjectRunTimedOut> | null =>
{
  if (end.kind === 'timed-out')
  {
    return { success: true, value: end };
  }

  return isToolInterrupted(end)
    ? { success: false, error: buildToolError(commandText, `it ${formatChildProcessOutcome(end)}`) }
    : null;
};

const CHECK_COMMAND_TEXT = 'cargo-rattle check';

// Whether the compiler takes the sources, which leaves the interface of each crate in the target folder.
const checkSources = async (params: {
  host: ToolHost;
  toolchain: InstalledToolchain;
  prepared: PreparedProject;
  bound: RunBound;
  reportLine: (line: string) => void;
}): Promise<BellResult<ToolRun & CheckRun>> =>
{
  return runReportingTool({
    host: params.host,
    toolchain: params.toolchain,
    folders: params.prepared.folders,
    toolArguments: ['check', '--warnings', 'allow'],
    bound: params.bound,
    reportLine: params.reportLine,
    reader: buildCheckReportReader(params.prepared.toolProject),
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
    toolchain: params.run.toolchain,
    prepared: prepared.value,
    bound: params.bound,
    reportLine: ignoreToolLine,
  });
};

type ProofRunOutcome = Omit<ProofOutcome, 'crates'> & DetailedProofOutcome;

const runProof = async (params: {
  host: ToolHost;
  run: ProofRun;
  options: string[];
}): Promise<BellResult<ProofRunOutcome>> =>
{
  const bound = startRunBound(params.run.timeoutSeconds);
  const crates = params.run.project.crates;
  const unsupportedAnswers = findUnsupportedCrateAnswers(crates);

  if (unsupportedAnswers !== null)
  {
    return {
      success: true,
      value: { crates: unsupportedAnswers, programs: [], findings: unknownFindings, proofInputDigest: null },
    };
  }

  const proofKitError = await findProofKitError(params.run.toolchain);

  if (proofKitError !== null)
  {
    return { success: false, error: proofKitError };
  }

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
        crates: buildRejectedCrateAnswers(crates, errors),
        programs: [],
        findings: buildRejectedFindings(errors),
        proofInputDigest: proofInputDigest,
      },
    };
  }

  const proof = await runReportingTool({
    host: params.host,
    toolchain: params.run.toolchain,
    folders: folders,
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

  return {
    success: true,
    value: { ...answers.value, programs: programs, proofInputDigest: proofInputDigest },
  };
};

// Without the search of the tool for an unfolded spec, a hint that no answer holds and that takes time.
const NO_UNFOLD_OPTION = '--no-unfold';
// Without its search for the values that break a goal, which the answer of a check does not hold either.
const NO_VALUES_OPTION = '--no-values';

const proveProject = async (host: ToolHost, run: ProofRun): Promise<BellResult<ProofOutcome>> =>
{
  const outcome = await runProof({ host: host, run: run, options: [NO_UNFOLD_OPTION, NO_VALUES_OPTION] });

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
  const outcome = await runProof({ host: host, run: run, options: [NO_UNFOLD_OPTION] });

  if (!outcome.success)
  {
    return outcome;
  }

  const { crates, proofInputDigest } = outcome.value;

  return { success: true, value: { crates: crates, proofInputDigest: proofInputDigest } };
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
// once: its tool refuses to build a library, takes one program per call, and compiles a library no program links with
// check alone.
const listBuildCommands = (toolProject: ToolProject, run: BuildRun): ToolCommand[] =>
{
  const { options } = toolModes[run.mode];

  if (run.toolchain.compiler.target !== 'aarch64-darwin')
  {
    return [{ name: 'build', options: options }];
  }

  const builds = listLinkedPrograms(toolProject).map(({ crateName }): ToolCommand =>
  {
    return { name: 'build', options: [...options, '--bin', crateName] };
  });

  return listUnlinkedLibraryNames(toolProject).length === 0
    ? builds
    : [...builds, { name: 'check', options: options }];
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
const findInterruptionError = (commandText: string, end: ToolRunEndFinished): BellError | null =>
{
  return isToolInterrupted(end) ? buildToolError(commandText, `it ${formatChildProcessOutcome(end)}`) : null;
};

// Why a command of a build did not end well: the errors of the sources, the timeout, or an error of the machine.
const explainFailedBuild = async (params: {
  host: ToolHost;
  run: ProjectRun;
  prepared: PreparedProject;
  bound: RunBound;
  // The one that did not end well.
  commandText: string;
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
    toolchain: params.run.toolchain,
    prepared: params.prepared,
    bound: params.bound,
    reportLine: ignoreToolLine,
  });

  if (!check.success)
  {
    return check;
  }

  const refusal = readBuildRefusal({
    toolProject: params.prepared.toolProject,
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
        commandText: `cargo-rattle ${command.name}`,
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

// A command of the tool that runs tests, with the reader of what it says.
type TestCommand = {
  options: string[];
  trailingArguments: string[];
  // null where the command ended before the first test.
  readAnswers: (end: ToolRunEndFinished, outputLines: string[]) => Result<TestAnswer[] | null, string>;
};

// The functions of the targets first. The examples in the docs of the libraries belong to none of the targets, and the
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

  if (run.target !== null || !hasLibrary(targets))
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

  const interruptionError = findInterruptionError('cargo-rattle test', end);

  if (interruptionError !== null)
  {
    return { success: false, error: interruptionError };
  }

  const answers = params.command.readAnswers(end, outputLines);

  if (!answers.success)
  {
    return { success: false, error: buildToolError('cargo-rattle test', answers.error) };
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

  return refusal.success ? refusal : { success: false, error: buildToolError('cargo-rattle test', refusal.error) };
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
    return { success: false, error: buildToolError('cargo-rattle contracts', outcome.error) };
  }

  if (outcome.value.kind !== 'listed')
  {
    return { success: true, value: outcome.value };
  }

  const sourceTexts = await loadSourceTexts(opened.prepared.folders, listSourceFilePaths(outcome.value));

  return sourceTexts.success
    ? { success: true, value: addDocComments(outcome.value, sourceTexts.value) }
    : sourceTexts;
};

const loadFunctions = async (host: ToolHost, run: ProjectRun): Promise<BellResult<FunctionsOutcome>> =>
{
  const bound = startRunBound(run.timeoutSeconds);
  const opened = await openProject(buildToolProject(run.project), run);

  if (opened.kind === 'ended')
  {
    return opened.result;
  }

  const listing = await runReportingTool({
    host: host,
    toolchain: run.toolchain,
    folders: opened.prepared.folders,
    toolArguments: ['contracts', '--all'],
    bound: bound,
    reportLine: (line) => reportToolLine(run, line),
    reader: buildFunctionsReportReader(opened.prepared.toolProject),
  });

  if (!listing.success)
  {
    return listing;
  }

  const outcome = readFunctionsOutcome(listing.value);

  return outcome.success
    ? { success: true, value: outcome.value }
    : { success: false, error: buildToolError('cargo-rattle contracts', outcome.error) };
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
  prepared: PreparedProject;
  logic: CheckedLogic;
  bound: RunBound;
}): Promise<BellResult<LintOutcome>> =>
{
  const { toolProject, folders } = params.prepared;
  const crates = toolProject.crates
    .filter((crate) => crate.kind !== 'generated-program')
    .filter((crate) => crate.package.name === toolProject.rootPackage.name);
  const closures = buildCrateClosures(toolProject.crates);
  const lints: SourceLint[] = [];

  for (const subject of ['contract', 'code'] as const)
  {
    const { commandText, buildArguments } = lintSteps[subject];

    for (const crate of crates)
    {
      const step = await runCompiler({
        host: params.host,
        toolchain: params.run.toolchain,
        folders: folders,
        bound: params.bound,
        compilerArguments: buildArguments({
          ...buildCrateRootFile(crate),
          cratesBelow: toolProject.crates
            .filter((entry) => entry.name !== crate.name && closures.get(crate.name)?.has(entry.name) === true)
            .map(buildCrateRootFile),
          outputPath: join(folders.temporaryFolderPath, 'linted'),
          logic: params.logic,
          interfaces: listCrateInterfaces({
            toolchainFolderPath: params.run.toolchain.folderPath,
            targetFolderPath: folders.targetFolderPath,
            crate: crate,
          }),
        }),
        // The outcome holds what a line of a known form says, and no other line.
        reportLine: (line, isKnown) => params.run.reportLine(line, isKnown),
        reader: buildLintReportReader(toolProject, subject),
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

  const proofKitPath = getProofKitPath(run.toolchain.folderPath);
  const recipeText = await loadRecipeText(proofKitPath);

  if (!recipeText.success)
  {
    return recipeText;
  }

  const logic = parseCheckedLogic(recipeText.value, proofKitPath);

  if (!logic.success)
  {
    return { success: false, error: buildToolchainError(logic.error) };
  }

  const opened = await openProject(buildToolProject(run.project), run);

  if (opened.kind === 'ended')
  {
    return opened.result;
  }

  const check = await checkSources({
    host: host,
    toolchain: run.toolchain,
    prepared: opened.prepared,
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
        prepared: opened.prepared,
        logic: logic.value,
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
    formatSources: (run) => formatSources(host, run),
    lintProject: (run) => lintProject(buildRunHost(host, run), run),
  };
};
