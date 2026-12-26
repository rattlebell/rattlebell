import type { ProofSystemIdentity } from '@rattlebell/contract/checks';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { CheckRun } from './cargo-rattle/check-report.ts';
import type { ToolFolders } from './cargo-rattle/project-folder.ts';
import type { ToolProject } from './cargo-rattle/tool-project.ts';
import type { RunBound, ToolHost } from './cargo-rattle/tool-run.ts';
import type {
  BuildOutcome,
  ContractsOutcome,
  InstalledProofToolchain,
  InstalledToolchain,
  ProjectRun,
  ProofOutcome,
  ProofRun,
  ProofSystem,
  SourceError,
  SourcesRejected,
} from './proof-system.ts';

import { lstat } from 'node:fs/promises';
import { join } from 'node:path';

import { formatChildProcessOutcome } from '@rattlebell/child-process/child-process';
import { attemptSystemCall } from '@rattlebell/contract/system-call';

import { readBuildRefusal, toSourcesRejected } from './cargo-rattle/build-answer.ts';
import { buildCheckReportReader } from './cargo-rattle/check-report.ts';
import { buildContractsReportReader, readContractsOutcome } from './cargo-rattle/contracts-report.ts';
import {
  buildRejectedCrateAnswers,
  findUnsupportedCrateAnswers,
  readProofAnswers,
} from './cargo-rattle/crate-answers.ts';
import { NO_MORE_TEXT } from './cargo-rattle/diagnostic-lines.ts';
import { findFunctionCounts, isRoutineLine } from './cargo-rattle/printed-lines.ts';
import {
  buildReadError,
  getToolFolders,
  loadProofRecordText,
  writeToolProject,
} from './cargo-rattle/project-folder.ts';
import { parseProofRecord, PROVED_PROGRAMS_PATH } from './cargo-rattle/proof-record.ts';
import { buildProveReportReader, lacksIncludedFile } from './cargo-rattle/prove-report.ts';
import {
  buildProofToolProject,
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

const PROOF_KIT_FOLDER_NAME = 'prove';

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
  return {
    code: 'build-failed',
    message: `cargo-rattle ${commandName} failed for a cause outside the sources of the project: ${cause}`,
    fix: 'Fix the cause it names on this machine or in the toolchain, then run the same command again.',
  };
};

const missingEntryCodes = ['ENOENT', 'ENOTDIR'];

// The tool takes the proof kit from the folder of its compiler alone, and refuses a link to one.
const findProofKitError = async (toolchain: InstalledProofToolchain): Promise<BellError | null> =>
{
  const proofKitPath = join(toolchain.folderPath, PROOF_KIT_FOLDER_NAME);
  const entry = await attemptSystemCall(() => lstat(proofKitPath));

  if (!entry.success && !missingEntryCodes.includes(entry.error.code))
  {
    return buildReadError({ subject: 'the proof kit', path: proofKitPath, systemCode: entry.error.code });
  }

  if (entry.success && entry.value.isDirectory())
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
  });
};

const proveProject = async (host: ToolHost, run: ProofRun): Promise<BellResult<ProofOutcome>> =>
{
  const bound = startRunBound(run.timeoutSeconds);
  const crates = run.project.crates;
  const unsupportedAnswers = findUnsupportedCrateAnswers(crates);

  if (unsupportedAnswers !== null)
  {
    return { success: true, value: { crates: unsupportedAnswers, programs: [] } };
  }

  const proofKitError = await findProofKitError(run.toolchain);

  if (proofKitError !== null)
  {
    return { success: false, error: proofKitError };
  }

  const prepared = await prepareProject(buildProofToolProject(run.project), run.workFolderPath);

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

  return { success: true, value: { crates: answers.value.crates, programs: programs } };
};

const buildProject = async (host: ToolHost, run: ProjectRun): Promise<BellResult<BuildOutcome>> =>
{
  const bound = startRunBound(run.timeoutSeconds);
  const opened = await openProject(run);

  if (opened.kind === 'ended')
  {
    return opened.result;
  }

  const { toolProject, folders } = opened.prepared;
  const build = await runTool({
    host: host,
    toolchain: run.toolchain,
    folders: folders,
    toolArguments: ['build'],
    bound: bound,
    reportLine: (line) => reportToolLine(run, line),
    takeOutputLine: (line) => reportToolLine(run, line),
  });

  if (!build.success)
  {
    return build;
  }

  const end = build.value.end;

  if (end.kind === 'exited' && end.exitCode === 0)
  {
    // A build puts no program above a library, so each has a name.
    const programs = listLinkedPrograms(toolProject).flatMap(({ crateName, name }) =>
    {
      return name === null ? [] : [{ name: name, filePath: join(folders.targetFolderPath, 'debug', crateName) }];
    });

    return {
      success: true,
      value: { kind: 'built', programs: programs, functionCounts: findFunctionCounts(build.value.errorLines) },
    };
  }

  if (end.kind === 'timed-out')
  {
    return { success: true, value: end };
  }

  if (isToolInterrupted(end))
  {
    return { success: false, error: buildToolError('build', `it ${formatChildProcessOutcome(end)}`) };
  }

  const check = await checkSources({
    host: host,
    toolchain: run.toolchain,
    prepared: opened.prepared,
    bound: bound,
  });

  if (!check.success)
  {
    return check;
  }

  const refusal = readBuildRefusal({
    toolProject: toolProject,
    buildErrorLines: build.value.errorLines,
    check: check.value,
  });

  if (!refusal.success)
  {
    return { success: false, error: buildToolError('build', refusal.error) };
  }

  return refusal;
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
    return { success: false, error: buildToolError('contracts', outcome.error) };
  }

  return outcome;
};

// The proof system of a release of the Rattle Foundation: the tool cargo-rattle, which stands beside its compiler in the
// folder of the toolchain.
export const createCargoRattle = (host: ToolHost): ProofSystem =>
{
  return {
    identity: cargoRattleIdentity,
    proveProject: (run) => proveProject(host, run),
    buildProject: (run) => buildProject(host, run),
    loadContracts: (run) => loadContracts(host, run),
  };
};
