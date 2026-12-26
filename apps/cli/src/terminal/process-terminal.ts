import { isatty } from 'node:tty';

import type { ProgramStreams } from '../command.ts';
import type { TerminalInput } from './index.ts';
import type { TerminalScreen } from './live-line.ts';
import type { TerminalOutput } from './render.ts';

const STDIN_FILE_DESCRIPTOR = 0;
const STDOUT_FILE_DESCRIPTOR = 1;
const STDERR_FILE_DESCRIPTOR = 2;

export const processTerminalOutput: TerminalOutput = {
  writeStdout: (text) =>
  {
    process.stdout.write(text);
  },
  writeStderr: (text) =>
  {
    process.stderr.write(text);
  },
};

export const findProcessScreen = (): TerminalScreen | null =>
{
  if (!process.stderr.isTTY)
  {
    return null;
  }

  return {
    getColumns: () => process.stderr.columns,
    // Reads NO_COLOR, FORCE_COLOR, and TERM as Node does.
    hasColors: process.stderr.hasColors(),
  };
};

export const getProcessProgramStreams = (): ProgramStreams =>
{
  const isStdinTerminal = isatty(STDIN_FILE_DESCRIPTOR);
  const isStdoutTerminal = isatty(STDOUT_FILE_DESCRIPTOR);

  return {
    isInteractive: isStdinTerminal && isStdoutTerminal,
    isInterruptShared: isStdinTerminal || isStdoutTerminal || isatty(STDERR_FILE_DESCRIPTOR),
  };
};

// Asks the descriptor, since the first read of process.stdin opens the stream, which a run without a question leaves
// closed.
export const findProcessTerminalInput = (): TerminalInput | null =>
{
  if (!isatty(STDIN_FILE_DESCRIPTOR))
  {
    return null;
  }

  return { openStream: () => process.stdin };
};
