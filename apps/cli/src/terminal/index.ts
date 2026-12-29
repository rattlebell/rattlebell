import type { Readable } from 'node:stream';

import type { AskPerson, PersonQuestion, ProgramStreams, ProgramTerminal } from '../command.ts';
import type { PersonView } from './draw-person.ts';
import type { PersonScreens, ProgramCall, TerminalOutput, TerminalRenderer, TerminalScreen } from './render.ts';

import { isCiEnvironment } from '../lib/ci-environment.ts';
import { isEnvironmentFlagSet, isEnvironmentSwitchOff } from '../lib/environment-switch.ts';
import { isActionsJob } from '../lib/github-actions.ts';
import { buildStatus, parseProse } from '../output/blocks.ts';
import { drawPersonBlocks } from './draw-person.ts';
import { drawPlainBlocks } from './draw-plain.ts';
import { createLiveRenderer } from './live-line.ts';
import { readPersonLine } from './person-question.ts';
import { buildPersonView, createJsonRenderer, createTextRenderer, formatEventText } from './render.ts';

export { drawPlainBlocks };
export { toDocumentedEvent } from './render.ts';
export type { PersonScreens, ProgramCall, TerminalOutput, TerminalScreen } from './render.ts';

// The terminal a person types at.
export type TerminalInput = {
  // Answers the same stream on every call, so what one question leaves unread reaches the next.
  openStream: () => Readable;
};

// The terminals of a run, null for a stream that is a file or a pipe.
export type TerminalScreens = {
  stdout: TerminalScreen | null;
  stderr: TerminalScreen | null;
};

export const isPlainChosen = (option: boolean | null, env: Record<string, string>): boolean =>
{
  return option ?? (isEnvironmentFlagSet(env, 'RATTLEBELL_PLAIN') && !isEnvironmentSwitchOff(env, 'RATTLEBELL_PLAIN'));
};

// A person reads a stream where it shows on a terminal of a run that is no JSON run and no run in CI.
export const findPersonScreens = (params: {
  isJson: boolean;
  screens: TerminalScreens;
  env: Record<string, string>;
}): PersonScreens =>
{
  return params.isJson || isCiEnvironment(params.env) ? { stdout: null, stderr: null } : params.screens;
};

// Live only where a person watches a terminal that can redraw a line: a pipe, a file, CI, a dumb terminal, and a
// terminal that tells no width, as a pseudo terminal with no window behind it does, get a line for each activity.
export const canRedrawLine = (screen: TerminalScreen, env: Record<string, string>): boolean =>
{
  return screen.getColumns() > 0
    && env['TERM'] !== 'dumb'
    && !isEnvironmentSwitchOff(env, 'RATTLEBELL_ANIMATION');
};

export const createTerminalRenderer = (params: {
  isJson: boolean;
  screens: PersonScreens;
  env: Record<string, string>;
  output: TerminalOutput;
  call: ProgramCall;
  // A value from 0 up to 1 for the animation of a live run.
  seed: number;
}): TerminalRenderer =>
{
  if (params.isJson)
  {
    return createJsonRenderer(params.output);
  }

  const createLines = (output: TerminalOutput): TerminalRenderer =>
  {
    return createTextRenderer({
      output: output,
      screens: params.screens,
      call: params.call,
      isActionsJob: isActionsJob(params.env),
    });
  };
  const screen = params.screens.stderr;

  return screen === null || !canRedrawLine(screen, params.env)
    ? createLines(params.output)
    : createLiveRenderer({
      createLines: createLines,
      output: params.output,
      screen: screen,
      seed: params.seed,
      readClockMs: () => performance.now(),
    });
};

export const createProgramTerminal = (params: {
  streams: ProgramStreams;
  // null where no person reads stderr.
  personScreen: TerminalScreen | null;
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
      const indent = params.personScreen === null ? '' : '  ';

      // The docker client sets the terminal raw for a program that draws on it, and there a line feed alone keeps the
      // column.
      params.output.writeStderr(params.screen === null ? `${line}\n` : `\r${indent}${line}\r\n`);
    },
  };
};

const drawQuestion = (question: PersonQuestion, view: PersonView | null): string =>
{
  const draw = (blocks: PersonQuestion['blocks']): string =>
  {
    return view === null ? drawPlainBlocks(blocks) : drawPersonBlocks(blocks, view);
  };
  const shown = draw(question.blocks);

  if (question.question === null)
  {
    return shown;
  }

  const asked = draw([buildStatus({ state: 'question', title: parseProse(question.question) })]);

  // The person types behind the question.
  return `${shown}${asked.trimEnd()} `;
};

// null unless a person both reads the question on stderr and can type the answer at a terminal.
export const createAskPerson = (params: {
  isPlain: boolean;
  // null where no person reads stderr.
  screen: TerminalScreen | null;
  // The terminal behind stdin; null when stdin is a file or a pipe.
  input: TerminalInput | null;
  output: TerminalOutput;
  programName: string;
  renderer: TerminalRenderer;
}): AskPerson | null =>
{
  const { input, screen } = params;

  if (input === null || screen === null)
  {
    return null;
  }

  return async (question) =>
  {
    // A live line would redraw over what the person types.
    params.renderer.close();
    params.output.writeStderr(
      drawQuestion(question, params.isPlain ? null : buildPersonView(screen, params.programName)),
    );

    const answer = await readPersonLine(input.openStream());

    if (answer === null && question.question !== null)
    {
      // An input that ended without a line leaves the cursor behind the question.
      params.output.writeStderr('\n');
    }

    return answer;
  };
};
