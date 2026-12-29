import type { UnboundedProcessEnd, UnboundedProcessOutcome } from '@rattlebell/child-process/foreground-process';
import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandContext, ProgramTerminal } from '../command.ts';

import { runChildProcess } from '@rattlebell/child-process/child-process';
import { runForegroundProcess } from '@rattlebell/child-process/foreground-process';
import { stopSignals } from '@rattlebell/child-process/interrupt';

import { parseRunningScripts, RUNNING_SCRIPTS_VARIABLE } from '../resolve/running-scripts.ts';

type ProgramStart = {
  command: string[];
  folderPath: string;
  env: Record<string, string>;
};

export type StartProgram = (start: ProgramStart) => Promise<UnboundedProcessOutcome>;

type StartContext = Pick<CommandContext, 'env' | 'programTerminal' | 'report'>;

// Whether SIGINT reaches the whole process group of what this bell starts. Under --json bell sends it there itself.
// Else the terminal does, or, also away from one, the bell of a script around this one.
export const isStartInterruptShared = (context: Pick<StartContext, 'env' | 'programTerminal'>): boolean =>
{
  return context.programTerminal === null
    || context.programTerminal.isInterruptShared
    || parseRunningScripts(context.env[RUNNING_SCRIPTS_VARIABLE] ?? null).some((script) => script.isInterruptShared);
};

const createTerminalStart = (terminal: ProgramTerminal, isInterruptShared: boolean): StartProgram =>
{
  return (start) =>
  {
    terminal.release();

    return runForegroundProcess({ ...start, isInterruptShared: isInterruptShared });
  };
};

// Which signals bell passes on to the whole process group of what it started, and which to its first process alone.
type ReportedStartSignals = {
  forwardedSignals: NodeJS.Signals[];
  childOnlySignals: NodeJS.Signals[];
};

const createReportedStart = (report: CommandContext['report'], signals: ReportedStartSignals): StartProgram =>
{
  return async (start) =>
  {
    const outcome = await runChildProcess({
      ...start,
      onLine: (stream, line) =>
      {
        report({ kind: 'program-output', stream: stream, line: line });
      },
      timeout: null,
      forwardedSignals: signals.forwardedSignals,
      childOnlySignals: signals.childOnlySignals,
    });

    if (outcome.kind === 'timed-out')
    {
      throw new Error('A program without a timeout was stopped by one.');
    }

    return outcome;
  };
};

// How what a person called starts: on the terminal itself, or, under --json, with each of its lines reported.
const createStart = (context: StartContext, reportedSignals: ReportedStartSignals): StartProgram =>
{
  return context.programTerminal === null
    ? createReportedStart(context.report, reportedSignals)
    : createTerminalStart(context.programTerminal, isStartInterruptShared(context));
};

export const createProgramStart = (context: StartContext): StartProgram =>
{
  return createStart(context, { forwardedSignals: stopSignals, childOnlySignals: [] });
};

// The signals of a script under --json reach the processes they reach at a terminal: its whole group gets the SIGINT of
// Ctrl+C and the SIGHUP of a terminal that closes, and its shell alone a SIGTERM sent to bell.
export const createScriptStart = (context: StartContext): StartProgram =>
{
  return createStart(context, { forwardedSignals: ['SIGINT', 'SIGHUP'], childOnlySignals: ['SIGTERM'] });
};

// Runs the process on this machine to its end.
export const runHostProcess = async (
  params: ProgramStart & {
    startProgram: StartProgram;
    // The fix where the system does not start it.
    refusedFix: string;
  },
): Promise<BellResult<UnboundedProcessEnd>> =>
{
  const outcome = await params.startProgram({
    command: params.command,
    folderPath: params.folderPath,
    env: params.env,
  });

  if (outcome.kind === 'not-started')
  {
    return {
      success: false,
      error: {
        code: 'host-unsupported',
        message: `The system refused to start ${params.command[0] ?? ''}: ${outcome.errorCode}.`,
        fix: params.refusedFix,
      },
    };
  }

  return { success: true, value: outcome };
};
