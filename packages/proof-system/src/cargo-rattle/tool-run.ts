import type { ChildProcessLineReporter, ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { ProjectRun, RunFolders } from '../proof-system.ts';
import type { ToolReportReader, ToolReportRun, ToolRunEnd, ToolRunEndFinished } from './diagnostic-lines.ts';
import type { ContainerFolders, ToolFolders, ToolPath } from './tool-places.ts';

import { join } from 'node:path';

import { RELEASE_COMPILER_PATH } from '@rattlebell/archive/compiler-archive-rules';
import { runChildProcess } from '@rattlebell/child-process/child-process';
import { cutMessage } from '@rattlebell/contract/reported-text';

import { toolPythonText } from '../tool-python.ts';
import { ERROR_LINE_PREFIX } from './diagnostic-lines.ts';
import { getToolPlaces, joinToolPath } from './tool-places.ts';

// How the tool starts, which differs between a machine that runs it itself and one that runs it in a container. It reads
// the folder of the toolchain and writes the work folder of the run, and no other of this machine. An error is a fault
// of that way, such as a container engine that does not answer, and ends the run as it is. It asks isInterrupted right
// before it starts the child, with no await between, because a SIGINT that came earlier never reaches the child.
export type StartTool = (
  params: Omit<Parameters<typeof runChildProcess>[0], 'user' | 'folderPath'> & Pick<ProjectRun, 'isInterrupted'> & {
    // Where the program runs. The command and the environment name each path as the tool does too.
    folderPath: ToolPath;
    // Both absolute and of this machine, whatever the tool calls them.
    toolchainFolderPath: string;
    workFolderPath: string;
  },
) => Promise<BellResult<ChildProcessOutcome>>;

// Starts the tool as a program of this machine, which can reach both folders as they stand.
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
  // Where the tool finds the folders of a run; null where it finds each at its path of this machine.
  containerFolders: ContainerFolders | null;
  // The program take-crates.py beside this file, where the tool can read it; null where no proof is handed a built crate,
  // since one that is ends with an error then.
  crateTakerPath: string | null;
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
const buildToolEnv = (host: ToolHost, folders: ToolFolders<ToolPath>): Record<string, string> =>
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

export const buildToolchainError = (cause: string): BellError =>
{
  return {
    code: 'toolchain-not-installed',
    message: `The toolchain cannot answer: ${cause}.`,
    fix: 'Install the toolchain again, then run the same command again.',
  };
};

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
  return line.startsWith(ERROR_LINE_PREFIX) && line.includes('(signal: 4, SIGILL)');
};

// A shell or a container can report SIGHUP, SIGINT or SIGTERM as 128 plus the signal number.
const interruptedExitCodes = [129, 130, 143];

// Whether something outside the tool stopped it, so its end says nothing about the project.
export const isToolInterrupted = (end: ToolRunEndFinished): boolean =>
{
  return end.kind === 'killed' || interruptedExitCodes.includes(end.exitCode);
};

export type ToolRun = {
  end: ToolRunEnd;
  // What the tool wrote to stderr.
  errorLines: string[];
};

type ProgramRunParams = {
  host: ToolHost;
  // The folders of this machine.
  run: RunFolders;
};

// Starts a program of the toolchain in the folder of the project. An error is a fault of the way it starts.
export const startToolchainProgram = async (
  params: ProgramRunParams & Pick<Parameters<StartTool>[0], 'command' | 'timeout' | 'onLine'>,
): Promise<BellResult<ChildProcessOutcome>> =>
{
  const { folders } = getToolPlaces(params.host, params.run);

  return params.host.startTool({
    command: params.command,
    folderPath: folders.projectFolderPath,
    env: buildToolEnv(params.host, folders),
    timeout: params.timeout,
    onLine: params.onLine,
    toolchainFolderPath: params.run.toolchain.folderPath,
    workFolderPath: params.run.workFolderPath,
  });
};

type BoundedRunParams = ProgramRunParams & {
  bound: RunBound;
};

// Runs a program within what is left of the bound of the run; where nothing is left, it starts nothing. An error is a
// fault of the way it starts.
const runBounded = async (
  params: BoundedRunParams & {
    command: string[];
    onLine: ChildProcessLineReporter;
    // For a program the system did not start.
    buildStartError: (errorCode: string) => BellError;
  },
): Promise<BellResult<ToolRunEnd>> =>
{
  const secondsLeft = params.bound === null
    ? null
    : Math.ceil(params.bound.timeoutSeconds - (Date.now() - params.bound.startedAtMs) / 1000);

  if (params.bound !== null && secondsLeft !== null && secondsLeft <= 0)
  {
    return { success: true, value: { kind: 'timed-out', timeoutSeconds: params.bound.timeoutSeconds } };
  }

  const started = await startToolchainProgram({
    host: params.host,
    run: params.run,
    command: params.command,
    timeout: secondsLeft === null ? null : { afterMs: secondsLeft * 1000, graceMs: TOOL_STOP_GRACE_MS },
    onLine: params.onLine,
  });

  if (!started.success)
  {
    return started;
  }

  const outcome = started.value;

  switch (outcome.kind)
  {
    case 'not-started':
      return { success: false, error: params.buildStartError(outcome.errorCode) };
    case 'timed-out':
    {
      if (params.bound === null)
      {
        throw new Error('A command without a bound ended at one.');
      }

      return { success: true, value: { kind: 'timed-out', timeoutSeconds: params.bound.timeoutSeconds } };
    }
    case 'exited':
    case 'killed':
      return { success: true, value: outcome };
  }
};

export type ToolRunParams = BoundedRunParams & {
  // What Python starts in place of the tool of the toolchain, with its own arguments; the tool itself when left out.
  toolCommand?: string[] | undefined;
  // The command of the tool with the options that are its own.
  toolArguments: string[];
  // What the command hands on to the programs it starts; nothing when left out.
  trailingArguments?: string[];
  // Takes each line of stderr, which the tool writes for a person.
  reportLine: (line: string) => void;
};

// Runs one command of the tool. An error is a fault of the machine.
export const runTool = async (
  params: ToolRunParams & { takeOutputLine: (line: string) => void; },
): Promise<BellResult<ToolRun>> =>
{
  const errorLines: string[] = [];
  const trailingArguments = params.trailingArguments ?? [];
  const { toolchainFolderPath, folders } = getToolPlaces(params.host, params.run);
  const toolCommand = params.toolCommand ?? [joinToolPath(toolchainFolderPath, TOOL_FILE_NAME)];
  const end = await runBounded({
    ...params,
    buildStartError: (errorCode) => buildPythonError(params.host, `the system answered ${errorCode}`),
    command: [
      params.host.pythonPath,
      // Python reads no variable and no module from outside its own installation.
      '-I',
      ...toolCommand,
      ...params.toolArguments,
      '--offline',
      '--compiler',
      toolchainFolderPath,
      '--target-dir',
      folders.targetFolderPath,
      // The tool reads no option of its own behind the two hyphens.
      ...(trailingArguments.length === 0 ? [] : ['--', ...trailingArguments]),
    ],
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

  if (!end.success)
  {
    return end;
  }

  const pythonRefusal = errorLines.find((line) => line.startsWith(PYTHON_REFUSED_PREFIX));

  if (pythonRefusal !== undefined)
  {
    return { success: false, error: buildPythonError(params.host, pythonRefusal) };
  }

  return { success: true, value: { end: end.value, errorLines: errorLines } };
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

// Runs a step of the compiler itself, which writes to stderr alone, and reads its lines as they come.
export const runCompiler = async <TFindings, TEnd>(
  params: BoundedRunParams & {
    compilerArguments: string[];
    // Takes each line of stderr up to the answer of the step; an unknown one has no form the step is known to write.
    reportLine: (line: string, isKnown: boolean) => void;
    reader: ToolReportReader<TFindings, TEnd>;
  },
): Promise<BellResult<ToolReportRun<TFindings, TEnd>>> =>
{
  const { toolchainFolderPath } = getToolPlaces(params.host, params.run);
  const compilerPath: ToolPath = joinToolPath(toolchainFolderPath, RELEASE_COMPILER_PATH);
  let report = params.reader.emptyReport;

  const end = await runBounded({
    ...params,
    buildStartError: (errorCode) =>
    {
      const installedCompilerPath = join(params.run.toolchain.folderPath, RELEASE_COMPILER_PATH);

      return buildToolchainError(`the system could not start ${installedCompilerPath} and answered ${errorCode}`);
    },
    command: [compilerPath, ...params.compilerArguments],
    onLine: (stream, line) =>
    {
      if (stream !== 'stderr')
      {
        return;
      }

      const hasAnswered = report.end !== null;

      report = params.reader.takeLine(report, line);

      // A step that is kept from going on past its answer complains of that, which is no error of the run.
      if (!hasAnswered)
      {
        params.reportLine(line, report.strayLine === null);
      }
    },
  });

  if (!end.success)
  {
    return end;
  }

  return { success: true, value: { end: end.value, report: report } };
};
