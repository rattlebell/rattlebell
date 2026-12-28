import type { ChildProcessEnd, ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { InstalledToolchain, ProjectRun } from '../proof-system.ts';
import type { ToolReportReader, ToolReportRun, ToolRunEnd, ToolRunEndFinished } from './diagnostic-lines.ts';
import type { ToolFolders } from './project-folder.ts';

import { join } from 'node:path';

import { runChildProcess } from '@rattlebell/child-process/child-process';
import { cutMessage } from '@rattlebell/contract/reported-text';

import { toolPythonText } from '../tool-python.ts';

// How the tool starts, which differs between a machine that runs it itself and one that runs it in a container. It reads
// the folder of the toolchain and writes the work folder of the run, and no other of this machine. An error is a fault
// of that way, such as a container engine that does not answer, and ends the run as it is. It asks isInterrupted right
// before it starts the child, with no await between, because a SIGINT that came earlier never reaches the child.
export type StartTool = (
  params: Omit<Parameters<typeof runChildProcess>[0], 'user'> & Pick<ProjectRun, 'isInterrupted'>,
) => Promise<BellResult<ChildProcessOutcome>>;

// Starts the tool as a program of this machine.
export const startNativeTool: StartTool = async (tool) =>
{
  if (tool.isInterrupted?.() === true)
  {
    return { success: true, value: { kind: 'killed', signal: 'SIGINT' } };
  }

  return { success: true, value: await runChildProcess(tool) };
};

export type ToolHost = {
  // Where the tool starts, of a version tool-python.ts allows.
  pythonPath: string;
  // The PATH of the tool, on which it finds a C compiler for a program with C code.
  pathVariable: string;
  startTool: StartTool;
};

// The host of one run, which hands isInterrupted of the run to every start, so no command has to pass it on.
export const buildRunHost = (host: ToolHost, run: Pick<ProjectRun, 'isInterrupted'>): ToolHost =>
{
  const { isInterrupted } = run;

  return isInterrupted === undefined
    ? host
    : { ...host, startTool: (tool) => host.startTool({ ...tool, isInterrupted: isInterrupted }) };
};

// The whole environment of a program of the toolchain, which gets no variable of this process.
export const buildToolEnv = (host: ToolHost, folders: ToolFolders): Record<string, string> =>
{
  return {
    PATH: host.pathVariable,
    HOME: folders.homeFolderPath,
    TMPDIR: folders.temporaryFolderPath,
    LANG: 'C.UTF-8',
  };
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
    fix: `Install ${toolPythonText} where the toolchain runs, then run the same command again.`,
  };
};

// The bound of a whole run, which each command of it shares; null for a run without one.
export type RunBound = {
  timeoutSeconds: number;
  // Unix time in milliseconds.
  startedAtMs: number;
} | null;

// The bound of a run that starts now.
export const startRunBound = (timeoutSeconds: number | null): RunBound =>
{
  return timeoutSeconds === null ? null : { timeoutSeconds: timeoutSeconds, startedAtMs: Date.now() };
};

// What the tool writes to stderr of a compiler the CPU refused an instruction.
export const isIllegalInstructionLine = (line: string): boolean =>
{
  return line.startsWith('error: ') && line.includes('(signal: 4, SIGILL)');
};

// The status the tool ends with once a SIGINT stopped it, as a shell names it.
const TOOL_INTERRUPTED_EXIT_CODE = 130;

// Whether something outside the tool stopped it, so its end says nothing about the project.
export const isToolInterrupted = (end: ToolRunEndFinished): boolean =>
{
  return end.kind === 'killed' || end.exitCode === TOOL_INTERRUPTED_EXIT_CODE;
};

export type ToolRun = {
  end: ToolRunEnd;
  // What the tool wrote to stderr.
  errorLines: string[];
};

const toToolRunEnd = (end: ChildProcessEnd, bound: RunBound): ToolRunEnd =>
{
  if (end.kind !== 'timed-out')
  {
    return end;
  }

  if (bound === null)
  {
    throw new Error('A command without a bound ended at one.');
  }

  return { kind: 'timed-out', timeoutSeconds: bound.timeoutSeconds };
};

export type ToolRunParams = {
  host: ToolHost;
  toolchain: InstalledToolchain;
  folders: ToolFolders;
  // The command of the tool with the options that are its own.
  toolArguments: string[];
  bound: RunBound;
  // Takes each line of stderr, which the tool writes for a person.
  reportLine: (line: string) => void;
};

// Runs one command of the tool in the folder of the project, within what is left of the bound of the run; where nothing
// is left, it starts nothing. An error is a fault of the machine.
export const runTool = async (
  params: ToolRunParams & { takeOutputLine: (line: string) => void; },
): Promise<BellResult<ToolRun>> =>
{
  const secondsLeft = params.bound === null
    ? null
    : Math.ceil(params.bound.timeoutSeconds - (Date.now() - params.bound.startedAtMs) / 1000);

  if (secondsLeft !== null && secondsLeft <= 0)
  {
    const end = toToolRunEnd({ kind: 'timed-out', exitCode: null }, params.bound);

    return { success: true, value: { end: end, errorLines: [] } };
  }

  const errorLines: string[] = [];
  const started = await params.host.startTool({
    command: [
      params.host.pythonPath,
      // Python reads no variable and no module from outside its own installation.
      '-I',
      join(params.toolchain.folderPath, TOOL_FILE_NAME),
      ...params.toolArguments,
      '--offline',
      '--compiler',
      params.toolchain.folderPath,
      '--target-dir',
      params.folders.targetFolderPath,
    ],
    folderPath: params.folders.projectFolderPath,
    env: buildToolEnv(params.host, params.folders),
    timeout: secondsLeft === null ? null : { afterMs: secondsLeft * 1000, graceMs: TOOL_STOP_GRACE_MS },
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

  return { success: true, value: { end: toToolRunEnd(outcome, params.bound), errorLines: errorLines } };
};

// Runs a command that answers in JSON lines, and reads them as they come.
export const runReportingTool = async <TFindings, TEnd>(
  params: ToolRunParams & { reader: ToolReportReader<TFindings, TEnd>; },
): Promise<BellResult<ToolRun & ToolReportRun<TFindings, TEnd>>> =>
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
