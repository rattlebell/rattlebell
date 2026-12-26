import type { CommandEventActivity } from '../command.ts';
import type { TerminalOutput, TerminalRenderer, TerminalScreen } from './render.ts';

import { drawStage, pickAnimation } from './animations.ts';
import { formatLiveFrame } from './frame.ts';
import { formatEventText } from './render.ts';

const FRAME_INTERVAL_MS = 80;

type LiveStep = {
  label: string;
  // With the share that is done.
  text: string;
  startedAtMs: number;
};

const LINE_START = '\r';
const ERASE_TO_LINE_END = '\x1b[K';
// Synchronized output, mode 2026: the terminal shows what stands between the two whole or not at all, and a
// terminal without the mode ignores both.
const SYNCHRONIZED_OUTPUT_BEGIN = '\x1b[?2026h';
const SYNCHRONIZED_OUTPUT_END = '\x1b[?2026l';

// The renderer of lines plus one line that passes: while an activity stands, its text and the seconds it runs follow
// the stage of an animation on the last row of stderr, and every other event is written as the renderer of lines writes
// it, above that line. Each change of the screen is one write that leaves no mode of the terminal set, so a run that ends
// at any point leaves it as it was.
export const createLiveRenderer = (params: {
  // Builds the renderer of lines over the output it is given.
  createLines: (output: TerminalOutput) => TerminalRenderer;
  output: TerminalOutput;
  // The terminal that shows stderr.
  screen: TerminalScreen;
  // A value from 0 up to 1 that picks the animation of the run and scatters its sparks.
  seed: number;
  // A clock in milliseconds that never goes back.
  readClockMs: () => number;
}): TerminalRenderer =>
{
  const animation = pickAnimation(params.seed);

  let step: LiveStep | null = null;
  let tick = 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  // Writes the text given, which ends at the start of a row, and the line on that row.
  const drawLineAfter = (text: string): void =>
  {
    if (step === null)
    {
      return;
    }

    const frame = formatLiveFrame({
      cells: drawStage({ animation: animation, tick: tick, seed: params.seed }),
      text: step.text,
      elapsedMs: params.readClockMs() - step.startedAtMs,
      columns: params.screen.getColumns(),
      hasColors: params.screen.hasColors,
    });

    params.output.writeStderr(
      `${SYNCHRONIZED_OUTPUT_BEGIN}${text}${LINE_START}${frame}${ERASE_TO_LINE_END}${SYNCHRONIZED_OUTPUT_END}`,
    );
  };

  const drawNextFrame = (): void =>
  {
    tick += 1;
    drawLineAfter('');
  };

  const close = (): void =>
  {
    if (timer !== null)
    {
      clearInterval(timer);
      timer = null;
    }

    if (step !== null)
    {
      params.output.writeStderr(`${LINE_START}${ERASE_TO_LINE_END}`);
      step = null;
    }
  };

  const showStep = (activity: CommandEventActivity): void =>
  {
    step = {
      label: activity.label,
      text: formatEventText(activity),
      // A step that counts up goes on, so its seconds do too.
      startedAtMs: step?.label === activity.label ? step.startedAtMs : params.readClockMs(),
    };
    // Unref'd, so the line never keeps the process alive.
    timer ??= setInterval(drawNextFrame, FRAME_INTERVAL_MS).unref();
    drawLineAfter('');
  };

  const lines = params.createLines({
    writeStdout: params.output.writeStdout,
    writeStderr: (text) =>
    {
      if (step === null)
      {
        params.output.writeStderr(text);
      }
      else
      {
        drawLineAfter(`${LINE_START}${ERASE_TO_LINE_END}${text}`);
      }
    },
  });

  return {
    renderEvent: (event) =>
    {
      if (event.kind === 'activity')
      {
        showStep(event);
      }
      else
      {
        lines.renderEvent(event);
      }
    },
    close: close,
    renderOutcome: (outcome) =>
    {
      close();
      lines.renderOutcome(outcome);
    },
  };
};
