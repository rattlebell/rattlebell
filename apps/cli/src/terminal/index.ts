import type { Readable } from 'node:stream';

import type { AskPerson, ProgramStreams, ProgramTerminal } from '../command.ts';
import type { TerminalScreen } from './live-line.ts';
import type { TerminalOutput, TerminalRenderer } from './render.ts';

import { isCiEnvironment } from '../lib/ci-environment.ts';
import { isEnvironmentSwitchOff } from '../lib/environment-switch.ts';
import { createLiveRenderer } from './live-line.ts';
import { readPersonLine } from './person-question.ts';
import { createJsonRenderer, createPlainRenderer, formatEventText } from './render.ts';

export type { TerminalScreen } from './live-line.ts';
export type { TerminalOutput } from './render.ts';

// The terminal a person types at.
export type TerminalInput = {
  // Answers the same stream on every call, so what one question leaves unread reaches the next.
  openStream: () => Readable;
};

type RenderModeJson = {
  kind: 'json';
};

type RenderModePlain = {
  kind: 'plain';
};

type RenderModeLive = {
  kind: 'live';
  screen: TerminalScreen;
};

type RenderMode = RenderModeJson | RenderModePlain | RenderModeLive;

// A person reads stderr where it shows on a terminal of a run that is no JSON run and no run in CI.
export const isPersonReadingStderr = (params: {
  isJson: boolean;
  screen: TerminalScreen | null;
  env: Record<string, string>;
}): boolean =>
{
  return !params.isJson && params.screen !== null && !isCiEnvironment(params.env);
};

// Live only where a person watches a terminal that can redraw a line: a pipe, a file, CI, a dumb terminal, and a
// terminal that tells no width, as a pseudo terminal with no window behind it does, get the plain lines.
export const pickRenderMode = (params: {
  isJson: boolean;
  // The terminal that shows stderr; null when stderr is a file or a pipe.
  screen: TerminalScreen | null;
  env: Record<string, string>;
}): RenderMode =>
{
  if (params.isJson)
  {
    return { kind: 'json' };
  }

  if (
    params.screen === null
    || !isPersonReadingStderr(params)
    || !(params.screen.getColumns() > 0)
    || params.env['TERM'] === 'dumb'
    || isEnvironmentSwitchOff(params.env, 'RATTLEBELL_ANIMATION')
  )
  {
    return { kind: 'plain' };
  }

  return { kind: 'live', screen: params.screen };
};

export const createTerminalRenderer = (params: {
  isJson: boolean;
  screen: TerminalScreen | null;
  env: Record<string, string>;
  output: TerminalOutput;
  // A value from 0 up to 1 for the animation of a live run.
  seed: number;
}): TerminalRenderer =>
{
  const mode = pickRenderMode({ isJson: params.isJson, screen: params.screen, env: params.env });

  switch (mode.kind)
  {
    case 'json':
      return createJsonRenderer(params.output);
    case 'plain':
      return createPlainRenderer(params.output);
    case 'live':
      return createLiveRenderer({ output: params.output, screen: mode.screen, seed: params.seed });
  }
};

export const createProgramTerminal = (params: {
  streams: ProgramStreams;
  // null when stderr is a file or a pipe.
  screen: TerminalScreen | null;
  output: TerminalOutput;
  renderer: TerminalRenderer;
}): ProgramTerminal =>
{
  return {
    ...params.streams,
    release: params.renderer.close,
    writeLine: (text) =>
    {
      const line = formatEventText({ kind: 'notice', text: text });

      // The docker client sets the terminal raw for a program that draws on it, and there a line feed alone keeps the
      // column.
      params.output.writeStderr(params.screen === null ? `${line}\n` : `\r${line}\r\n`);
    },
  };
};

// null unless a person both reads the question on stderr and can type the answer at a terminal.
export const createAskPerson = (params: {
  isJson: boolean;
  screen: TerminalScreen | null;
  // The terminal behind stdin; null when stdin is a file or a pipe.
  input: TerminalInput | null;
  env: Record<string, string>;
  renderer: TerminalRenderer;
}): AskPerson | null =>
{
  const input = params.input;

  if (input === null || !isPersonReadingStderr(params))
  {
    return null;
  }

  return (question) =>
  {
    // A live line would redraw over what the person types.
    params.renderer.close();
    params.renderer.renderEvent({ kind: 'notice', text: question });

    return readPersonLine(input.openStream());
  };
};
