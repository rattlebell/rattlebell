import type { Readable, Writable } from 'node:stream';
import type { WriteStream } from 'node:tty';

import { buffer } from 'node:stream/consumers';
import { isatty } from 'node:tty';

import { isSystemError } from '@rattlebell/contract/system-call';

import type { ProgramStreams } from '../command.ts';
import type { TerminalInput, TerminalScreens } from './index.ts';
import type { TerminalOutput, TerminalScreen } from './render.ts';

const STDIN_FILE_DESCRIPTOR = 0;
const STDOUT_FILE_DESCRIPTOR = 1;
const STDERR_FILE_DESCRIPTOR = 2;

// A reader such as head can finish before the command does. Leave that pipe alone and finish the work, including any
// writes to the other stream. Listen only once the terminal writes, since a protocol handles its own broken connection.
export const createTerminalWriter = (open: () => Writable): (text: string) => void =>
{
  let stream: Writable | null = null;
  let readerEnded = false;

  return (text) =>
  {
    if (stream === null)
    {
      stream = open();
      stream.on('error', (error) =>
      {
        if (!isSystemError(error) || error.code !== 'EPIPE')
        {
          throw error;
        }

        readerEnded = true;
      });
    }

    if (!readerEnded)
    {
      stream.write(text);
    }
  };
};

export const processTerminalOutput: TerminalOutput = {
  writeStdout: createTerminalWriter(() => process.stdout),
  writeStderr: createTerminalWriter(() => process.stderr),
};

const findStreamScreen = (stream: WriteStream): TerminalScreen | null =>
{
  if (!stream.isTTY)
  {
    return null;
  }

  return {
    getColumns: () => stream.columns,
    // Reads NO_COLOR, FORCE_COLOR, and TERM as Node does.
    hasColors: stream.hasColors(),
  };
};

export const findProcessScreens = (): TerminalScreens =>
{
  return { stdout: findStreamScreen(process.stdout), stderr: findStreamScreen(process.stderr) };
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

export const loadProcessStdin = (): Promise<Uint8Array> =>
{
  return buffer(process.stdin);
};

// For a protocol, whose client reads each byte of stdout, so nothing but the command that speaks it may write there.
export const openProcessStreams = (): { input: Readable; output: Writable; } =>
{
  // A client that went away reads stderr no more either. A notice would then end bell with EPIPE, before the children of
  // its calls are gone.
  process.stderr.on('error', () => undefined);

  return { input: process.stdin, output: process.stdout };
};
