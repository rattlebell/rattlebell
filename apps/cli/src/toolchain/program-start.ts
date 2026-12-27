import type { UnboundedProcessEnd, UnboundedProcessOutcome } from '@rattlebell/child-process/foreground-process';
import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandContext, ProgramTerminal } from '../command.ts';
import type { RunningScript } from '../resolve/running-scripts.ts';

import { runChildProcess } from '@rattlebell/child-process/child-process';
import { endingSignals, runForegroundProcess } from '@rattlebell/child-process/foreground-process';

import { parseRunningScripts, RUNNING_SCRIPTS_VARIABLE } from '../resolve/running-scripts.ts';

type ProgramStart = {
  command: string[];
  folderPath: string;
  env: Record<string, string>;
};

export type StartProgram = (start: ProgramStart) => Promise<UnboundedProcessOutcome>;

// The signals the whole process group of this bell gets, so what it starts there has them without it.
export const listSharedSignals = (isInterruptShared: boolean, runningScripts: RunningScript[]): NodeJS.Signals[] =>
{
  if (runningScripts.some((script) => script.isGroupSignaled))
  {
    return endingSignals;
  }

  return isInterruptShared ? ['SIGINT'] : [];
};

const createTerminalStart = (terminal: ProgramTerminal, env: CommandContext['env']): StartProgram =>
{
  const runningScripts = parseRunningScripts(env[RUNNING_SCRIPTS_VARIABLE] ?? null);
  const sharedSignals = listSharedSignals(terminal.isInterruptShared, runningScripts);

  return (start) =>
  {
    terminal.release();

    return runForegroundProcess({ ...start, sharedSignals: sharedSignals });
  };
};

const createReportedStart = (report: CommandContext['report']): StartProgram =>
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
      forwardedSignals: endingSignals,
    });

    if (outcome.kind === 'timed-out')
    {
      throw new Error('A program without a timeout was stopped by one.');
    }

    return outcome;
  };
};

type StartContext = Pick<CommandContext, 'env' | 'programTerminal' | 'report'>;

// How what a person called starts: on the terminal itself, or, under --json, with each of its lines reported.
export const createProgramStart = (context: StartContext): StartProgram =>
{
  return context.programTerminal === null
    ? createReportedStart(context.report)
    : createTerminalStart(context.programTerminal, context.env);
};

// Runs the process on this machine to its end.
export const runHostProcess = async (
  params: ProgramStart & {
    context: StartContext;
    // The fix where the system does not start it.
    refusedFix: string;
  },
): Promise<BellResult<UnboundedProcessEnd>> =>
{
  const startProgram = createProgramStart(params.context);
  const outcome = await startProgram({ command: params.command, folderPath: params.folderPath, env: params.env });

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
