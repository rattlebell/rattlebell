import type { ChildProcessEnd } from '@rattlebell/child-process/child-process';
import type { ProofSystemIdentity } from '@rattlebell/contract/checks';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { CheckReport } from './cargo-rattle/check-report.ts';
import type { ToolFolders } from './cargo-rattle/project-folder.ts';
import type { ToolProject } from './cargo-rattle/tool-project.ts';
import type { ToolHost } from './cargo-rattle/tool-run.ts';
import type {
  BuildOutcome,
  ContractsOutcome,
  InstalledProofToolchain,
  InstalledToolchain,
  ProjectRun,
  ProofOutcome,
  ProofProject,
  ProofRun,
  ProofSystem,
  SourceError,
} from './proof-system.ts';

import { stat } from 'node:fs/promises';
import { join } from 'node:path';

import { formatChildProcessOutcome } from '@rattlebell/child-process/child-process';

import { readBuildRefusal, toSourcesRejected } from './cargo-rattle/build-answer.ts';
import { buildCheckReportReader } from './cargo-rattle/check-report.ts';
import { buildContractsReportReader, readContractsOutcome } from './cargo-rattle/contracts-report.ts';
import {
  buildRejectedCrateAnswers,
  findUnsupportedCrateAnswers,
  readCrateAnswers,
} from './cargo-rattle/crate-answers.ts';
import { getToolFolders, loadProofRecordText, writeToolProject } from './cargo-rattle/project-folder.ts';
import { parseProofRecord } from './cargo-rattle/proof-record.ts';
import { buildProveReportReader, lacksIncludedFile } from './cargo-rattle/prove-report.ts';
import { buildToolProject, listProjectErrors } from './cargo-rattle/tool-project.ts';
import { runReportingTool, runTool } from './cargo-rattle/tool-run.ts';

export type { StartTool, ToolHost } from './cargo-rattle/tool-run.ts';

export const cargoRattleIdentity: ProofSystemIdentity = { name: 'cargo-rattle', methodVersion: 1 };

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

const isFolder = async (path: string): Promise<boolean> =>
{
  try
  {
    return (await stat(path)).isDirectory();
  }
  catch
  {
    return false;
  }
};

// The tool takes the proof kit from the folder of its compiler alone, and refuses a link to one.
const findProofKitError = async (toolchain: InstalledProofToolchain): Promise<BellError | null> =>
{
  const proofKitPath = join(toolchain.folderPath, PROOF_KIT_FOLDER_NAME);

  if (await isFolder(proofKitPath))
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

const prepareProject = async (project: ProofProject, workFolderPath: string): Promise<BellResult<PreparedProject>> =>
{
  const toolProject = buildToolProject(project);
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

// The whole seconds left of a bound since a time in ms; null for no bound, and 0 once it passed.
const getSecondsLeft = (timeoutSeconds: number | null, startedAtMs: number): number | null =>
{
  return timeoutSeconds === null
    ? null
    : Math.max(0, Math.ceil(timeoutSeconds - (Date.now() - startedAtMs) / 1000));
};

type CheckRun = {
  end: ChildProcessEnd;
  report: CheckReport;
};

// Runs check over a project another command of the tool refused, for what that command does not say.
const checkSources = async (params: {
  host: ToolHost;
  toolchain: InstalledToolchain;
  prepared: PreparedProject;
  timeoutSeconds: number | null;
}): Promise<BellResult<CheckRun>> =>
{
  return runReportingTool({
    host: params.host,
    toolchain: params.toolchain,
    folders: params.prepared.folders,
    toolArguments: ['check', '--warnings', 'allow'],
    timeoutSeconds: params.timeoutSeconds,
    reportLine: () =>
    {
      // It says nothing to a person the other command did not.
    },
    reader: buildCheckReportReader(params.prepared.toolProject),
  });
};

const proveProject = async (host: ToolHost, run: ProofRun): Promise<BellResult<ProofOutcome>> =>
{
  const startedAtMs = Date.now();
  const crates = run.project.crates;
  const unsupportedAnswers = findUnsupportedCrateAnswers(crates);

  if (unsupportedAnswers !== null)
  {
    return { success: true, value: { crates: unsupportedAnswers } };
  }

  const proofKitError = await findProofKitError(run.toolchain);

  if (proofKitError !== null)
  {
    return { success: false, error: proofKitError };
  }

  const prepared = await prepareProject(run.project, run.workFolderPath);

  if (!prepared.success)
  {
    return prepared;
  }

  const { toolProject, folders, errors } = prepared.value;

  if (errors.length > 0)
  {
    return { success: true, value: { crates: buildRejectedCrateAnswers(crates, errors) } };
  }

  const proof = await runReportingTool({
    host: host,
    toolchain: run.toolchain,
    folders: folders,
    // Without its two searches for a hint, which no answer holds and which take time.
    toolArguments: ['prove', '--no-unfold', '--no-values'],
    timeoutSeconds: run.timeoutSeconds,
    reportLine: run.reportLine,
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
    ? await checkSources({
      host: host,
      toolchain: run.toolchain,
      prepared: prepared.value,
      timeoutSeconds: getSecondsLeft(run.timeoutSeconds, startedAtMs),
    })
    : null;

  if (check !== null && !check.success)
  {
    return check;
  }

  const answers = readCrateAnswers({
    toolProject: toolProject,
    end: proof.value.end,
    timeoutSeconds: run.timeoutSeconds,
    report: proof.value.report,
    checkReport: check?.value.report ?? null,
    record: parseProofRecord(recordText.value),
    lastErrorLine: proof.value.errorLines.at(-1) ?? null,
  }, run.toolchain.integrities.compilerIntegrity);

  if (!answers.success)
  {
    return { success: false, error: buildToolchainError(answers.error) };
  }

  return { success: true, value: { crates: answers.value } };
};

const buildProject = async (host: ToolHost, run: ProjectRun): Promise<BellResult<BuildOutcome>> =>
{
  const startedAtMs = Date.now();
  const prepared = await prepareProject(run.project, run.workFolderPath);

  if (!prepared.success)
  {
    return prepared;
  }

  const { toolProject, folders, errors } = prepared.value;
  const rejected = toSourcesRejected(errors);

  if (rejected !== null)
  {
    return { success: true, value: rejected };
  }

  const build = await runTool({
    host: host,
    toolchain: run.toolchain,
    folders: folders,
    toolArguments: ['build'],
    timeoutSeconds: run.timeoutSeconds,
    reportLine: run.reportLine,
    takeOutputLine: run.reportLine,
  });

  if (!build.success)
  {
    return build;
  }

  const end = build.value.end;

  if (end.kind === 'exited' && end.exitCode === 0)
  {
    const programFilePath = toolProject.rootCrate.kind === 'program'
      ? join(folders.targetFolderPath, 'debug', toolProject.rootCrate.name)
      : null;

    return { success: true, value: { kind: 'built', programFilePath: programFilePath } };
  }

  if (end.kind === 'killed')
  {
    return { success: false, error: buildToolError('build', `it ${formatChildProcessOutcome(end)}`) };
  }

  const secondsLeft = getSecondsLeft(run.timeoutSeconds, startedAtMs);

  if (run.timeoutSeconds !== null && (end.kind === 'timed-out' || secondsLeft === 0))
  {
    return { success: true, value: { kind: 'timed-out', timeoutSeconds: run.timeoutSeconds } };
  }

  const check = await checkSources({
    host: host,
    toolchain: run.toolchain,
    prepared: prepared.value,
    timeoutSeconds: secondsLeft,
  });

  if (!check.success)
  {
    return check;
  }

  if (check.value.end.kind === 'timed-out' && run.timeoutSeconds !== null)
  {
    return { success: true, value: { kind: 'timed-out', timeoutSeconds: run.timeoutSeconds } };
  }

  const refusal = readBuildRefusal({
    toolProject: toolProject,
    buildErrorLines: build.value.errorLines,
    checkReport: check.value.report,
  });

  if (!refusal.success)
  {
    return { success: false, error: buildToolError('build', refusal.error) };
  }

  return refusal;
};

const loadContracts = async (host: ToolHost, run: ProjectRun): Promise<BellResult<ContractsOutcome>> =>
{
  const prepared = await prepareProject(run.project, run.workFolderPath);

  if (!prepared.success)
  {
    return prepared;
  }

  const { toolProject, folders, errors } = prepared.value;
  const rejected = toSourcesRejected(errors);

  if (rejected !== null)
  {
    return { success: true, value: rejected };
  }

  const contracts = await runReportingTool({
    host: host,
    toolchain: run.toolchain,
    folders: folders,
    toolArguments: ['contracts', '--all'],
    timeoutSeconds: run.timeoutSeconds,
    reportLine: run.reportLine,
    reader: buildContractsReportReader(toolProject),
  });

  if (!contracts.success)
  {
    return contracts;
  }

  if (contracts.value.end.kind === 'timed-out' && run.timeoutSeconds !== null)
  {
    return { success: true, value: { kind: 'timed-out', timeoutSeconds: run.timeoutSeconds } };
  }

  const outcome = readContractsOutcome(contracts.value.report);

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
