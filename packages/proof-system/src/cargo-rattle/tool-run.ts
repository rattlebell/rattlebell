import type {
  ChildProcessEnd,
  ChildProcessLineReporter,
  ChildProcessOutcome,
  ChildProcessTimeout,
} from '@rattlebell/child-process/child-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { InstalledToolchain } from '../proof-system.ts';
import type { ToolReport, ToolReportReader } from './diagnostic-lines.ts';
import type { ToolFolders } from './project-folder.ts';

import { join } from 'node:path';

import { cutMessage } from './reported-text.ts';

// How the tool starts, which differs between a machine that runs it itself and one that runs it in a container. An error
// is a fault of that way, such as a container engine that does not answer, and ends the run as it is.
export type StartTool = (params: {
  command: string[];
  folderPath: string;
  env: Record<string, string>;
  // Every folder of this machine the run reads, and every one it writes. A container mounts each at the same path,
  // because the command and the output name them.
  readFolderPaths: string[];
  writtenFolderPaths: string[];
  // null for a run without a bound.
  timeout: ChildProcessTimeout | null;
  onLine: ChildProcessLineReporter;
}) => Promise<BellResult<ChildProcessOutcome>>;

export type ToolHost = {
  // Python 3.11 or later, where the tool starts.
  pythonPath: string;
  // The PATH of the tool, on which it finds a C compiler for a program with C code.
  pathVariable: string;
  startTool: StartTool;
};

// How long the tool has to end after the timeout of a run.
const TOOL_STOP_GRACE_MS = 2000;

// The last ones, so an output of any length takes a bounded memory.
const KEPT_ERROR_LINE_MAX_COUNT = 1000;

const TOOL_FILE_NAME = 'cargo-rattle';

// What the tool says on a Python too old for it, before it does anything.
const PYTHON_REFUSED_PREFIX = 'cargo-rattle: this needs Python';

const buildPythonError = (host: ToolHost, cause: string): BellError =>
{
  return {
    code: 'host-unsupported',
    message: `The tool cargo-rattle of the toolchain could not run with ${host.pythonPath}: ${cause}.`,
    fix: 'Install Python 3.11 or later where the toolchain runs, then run the same command again.',
  };
};

type ToolRun = {
  end: ChildProcessEnd;
  // What the tool wrote to stderr.
  errorLines: string[];
};

export type ToolRunParams = {
  host: ToolHost;
  toolchain: InstalledToolchain;
  folders: ToolFolders;
  // The command of the tool with the options that are its own.
  toolArguments: string[];
  timeoutSeconds: number | null;
  // Takes each line of stderr, which the tool writes for a person.
  reportLine: (line: string) => void;
};

// Runs one command of the tool in the folder of the project. An error is a fault of the machine.
export const runTool = async (
  params: ToolRunParams & { takeOutputLine: (line: string) => void; },
): Promise<BellResult<ToolRun>> =>
{
  const errorLines: string[] = [];
  const started = await params.host.startTool({
    command: [
      params.host.pythonPath,
      // Python reads no variable and no module from outside its own installation.
      '-I',
      join(params.toolchain.buildFolderPath, TOOL_FILE_NAME),
      ...params.toolArguments,
      '--offline',
      '--compiler',
      params.toolchain.buildFolderPath,
      '--target-dir',
      params.folders.targetFolderPath,
    ],
    folderPath: params.folders.projectFolderPath,
    env: {
      PATH: params.host.pathVariable,
      HOME: params.folders.homeFolderPath,
      TMPDIR: params.folders.temporaryFolderPath,
      LANG: 'C.UTF-8',
    },
    readFolderPaths: [params.toolchain.buildFolderPath],
    writtenFolderPaths: [params.folders.workFolderPath],
    timeout: params.timeoutSeconds === null
      ? null
      : { afterMs: params.timeoutSeconds * 1000, graceMs: TOOL_STOP_GRACE_MS },
    onLine: (stream, line) =>
    {
      if (stream === 'stdout')
      {
        params.takeOutputLine(line);

        return;
      }

      params.reportLine(line);
      errorLines.push(cutMessage(line));

      if (errorLines.length > KEPT_ERROR_LINE_MAX_COUNT)
      {
        errorLines.shift();
      }
    },
  });

  if (!started.success)
  {
    return started;
  }

  const outcome = started.value;

  if (outcome.kind === 'not-started')
  {
    return { success: false, error: buildPythonError(params.host, `the system answered ${outcome.errorCode}`) };
  }

  const pythonRefusal = errorLines.find((line) => line.startsWith(PYTHON_REFUSED_PREFIX));

  if (pythonRefusal !== undefined)
  {
    return { success: false, error: buildPythonError(params.host, pythonRefusal) };
  }

  return { success: true, value: { end: outcome, errorLines: errorLines } };
};

// Runs a command that answers in JSON lines, and reads them as they come.
export const runReportingTool = async <TFindings, TEnd>(
  params: ToolRunParams & { reader: ToolReportReader<TFindings, TEnd>; },
): Promise<BellResult<ToolRun & { report: ToolReport<TFindings, TEnd>; }>> =>
{
  let report = params.reader.emptyReport;

  const run = await runTool({
    ...params,
    toolArguments: [...params.toolArguments, '--message-format', 'json'],
    takeOutputLine: (line) =>
    {
      report = params.reader.takeLine(report, line);
    },
  });

  if (!run.success)
  {
    return run;
  }

  return { success: true, value: { ...run.value, report: report } };
};
