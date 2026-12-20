import type { TerminalScreen } from './live-line.ts';
import type { TerminalOutput } from './render.ts';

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
