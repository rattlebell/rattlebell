import type { ProofSystemIdentity } from '@rattlebell/contract/checks';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { CheckRun } from './cargo-rattle/check-report.ts';
import type { ToolRunEnd } from './cargo-rattle/diagnostic-lines.ts';
import type { CrateRootFile } from './cargo-rattle/lint-steps.ts';
import type { ToolFolders } from './cargo-rattle/project-folder.ts';
import type { CheckedLogic } from './cargo-rattle/proof-kit.ts';
import type { ToolProject } from './cargo-rattle/tool-project.ts';
import type { RunBound, ToolHost, ToolRun } from './cargo-rattle/tool-run.ts';
import type {
  BuildMode,
  BuildOutcome,
  BuildRun,
  BuiltProgram,
  ContractsOutcome,
  CrateAnswer,
  DetailedProofOutcome,
  InstalledProofToolchain,
  InstalledToolchain,
  LintOutcome,
  ProjectRun,
  ProjectRunTimedOut,
  ProjectRunUnanswered,
  ProofCrate,
  ProofOutcome,
  ProofRun,
  ProofSystem,
  SourceError,
  SourceLint,
  SourcesRejected,
} from './proof-system.ts';

import { lstat } from 'node:fs/promises';
import { join } from 'node:path';

import { formatChildProcessOutcome } from '@rattlebell/child-process/child-process';

import { readBuildRefusal, readCheckOutcome, toSourcesRejected } from './cargo-rattle/build-answer.ts';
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
import { getProofKitPath, parseCheckedLogic } from './cargo-rattle/proof-kit.ts';
import { parseProofRecord, PROOF_RECORD_PATH, PROVED_PROGRAMS_PATH } from './cargo-rattle/proof-record.ts';
import { buildProveReportReader, lacksIncludedFile } from './cargo-rattle/prove-report.ts';
import {
  buildProofToolProject,
  buildToolProject,
  correctProvingLine,
  listLinkedPrograms,
  listProjectErrors,
} from './cargo-rattle/tool-project.ts';
import {
  buildToolchainError,
  isToolInterrupted,
  runCompiler,
  runReportingTool,
  runTool,
  startRunBound,
} from './cargo-rattle/tool-run.ts';

export type { StartTool, ToolHost } from './cargo-rattle/tool-run.ts';
export { isIllegalInstructionLine, startNativeTool } from './cargo-rattle/tool-run.ts';

// The version 2 proves the programs below bins/ of a package with it, which the version 1 left out.
export const cargoRattleIdentity: ProofSystemIdentity = { name: 'cargo-rattle', methodVersion: 2 };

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
};

const prepareProject = async (
  toolProject: ToolProject,
  workFolderPath: string,
): Promise<BellResult<PreparedProject>> =>
{
  const folders = getToolFolders(workFolderPath);
  const written = await writeToolProject(toolProject, folders);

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
const openProject = async (run: ProjectRun): Promise<OpenedProject> =>
{
  const prepared = await prepareProject(buildToolProject(run.project), run.workFolderPath);

  if (!prepared.success)
  {
    return { kind: 'ended', result: prepared };
  }

  const rejected = toSourcesRejected(prepared.value.errors);

  return rejected === null
    ? { kind: 'ready', prepared: prepared.value }
    : { kind: 'ended', result: { success: true, value: rejected } };
};

const reportToolLine = (run: ProjectRun, line: string): void =>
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
  const prepared = await prepareProject(buildToolProject(params.run.project), params.run.workFolderPath);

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

type ProofRunOutcome = Pick<ProofOutcome, 'programs'> & DetailedProofOutcome;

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
    return { success: true, value: { crates: unsupportedAnswers, programs: [] } };
  }

  const proofKitError = await findProofKitError(params.run.toolchain);

  if (proofKitError !== null)
  {
    return { success: false, error: proofKitError };
  }

  const prepared = await prepareProject(buildProofToolProject(params.run.project), params.run.workFolderPath);

  if (!prepared.success)
  {
    return prepared;
  }

  const { toolProject, folders, errors } = prepared.value;

  if (errors.length > 0)
  {
    return { success: true, value: { crates: buildRejectedCrateAnswers(crates, errors), programs: [] } };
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

  return { success: true, value: { crates: answers.value.crates, programs: programs } };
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

  return { success: true, value: { crates: crates, programs: outcome.value.programs } };
};

const proveProjectInDetail = async (host: ToolHost, run: ProofRun): Promise<BellResult<DetailedProofOutcome>> =>
{
  const outcome = await runProof({ host: host, run: run, options: [NO_UNFOLD_OPTION] });

  return outcome.success ? { success: true, value: { crates: outcome.value.crates } } : outcome;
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
  const opened = await openProject(run);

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

const loadContracts = async (host: ToolHost, run: ProjectRun): Promise<BellResult<ContractsOutcome>> =>
{
  const bound = startRunBound(run.timeoutSeconds);
  const opened = await openProject(run);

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

const buildCrateRootFile = (crate: ProofCrate): CrateRootFile =>
{
  return { name: crate.name, rootFilePath: `${crate.name}/${crate.rootFilePath}` };
};

// The lints of the root and its programs, once a check left the interfaces of the crates they depend on in the target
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
  const crates = [toolProject.rootCrate, ...toolProject.programs.map((program) => program.crate)];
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
          otherCrates: toolProject.crates.filter((entry) => entry.name !== crate.name).map(buildCrateRootFile),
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

  const opened = await openProject(run);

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
    proveProject: (run) => proveProject(host, run),
    proveProjectInDetail: (run) => proveProjectInDetail(host, run),
    buildProject: (run) => buildProject(host, run),
    loadContracts: (run) => loadContracts(host, run),
    formatSources: (run) => formatSources(host, run),
    lintProject: (run) => lintProject(host, run),
  };
};
