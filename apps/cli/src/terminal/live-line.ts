import type { TerminalOutput, TerminalRenderer } from './render.ts';

import { drawStage, pickAnimation } from './animations.ts';
import { formatLiveFrame } from './frame.ts';
import { createPlainRenderer, formatEventLine, formatEventText } from './render.ts';

// The terminal that shows stderr.
export type TerminalScreen = {
  getColumns: () => number;
  hasColors: boolean;
};

const FRAME_INTERVAL_MS = 80;

const LINE_START = '\r';
const ERASE_TO_LINE_END = '\x1b[K';
// Synchronized output, mode 2026: the terminal shows what stands between the two whole or not at all, and a
// terminal without the mode ignores both.
const SYNCHRONIZED_OUTPUT_BEGIN = '\x1b[?2026h';
const SYNCHRONIZED_OUTPUT_END = '\x1b[?2026l';

// The plain renderer plus one line that passes: while an activity stands, its text follows the stage of an animation
// on the last row of stderr, and every other event is written as the plain renderer writes it, above that line. Each
// change of the screen is one write that leaves no mode of the terminal set, so a run that ends at any point leaves it
// as it was.
export const createLiveRenderer = (params: {
  output: TerminalOutput;
  screen: TerminalScreen;
  // A value from 0 up to 1 that picks the animation of the run and scatters its sparks.
  seed: number;
}): TerminalRenderer =>
{
  const plain = createPlainRenderer(params.output);
  const animation = pickAnimation(params.seed);

  let activityText: string | null = null;
  let tick = 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  // Writes the text given, which ends at the start of a row, and the line on that row.
  const drawLineAfter = (text: string): void =>
  {
    if (activityText === null)
    {
      return;
    }

    const frame = formatLiveFrame({
      cells: drawStage({ animation: animation, tick: tick, seed: params.seed }),
      text: activityText,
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

    if (activityText !== null)
    {
      params.output.writeStderr(`${LINE_START}${ERASE_TO_LINE_END}`);
      activityText = null;
    }
  };

  return {
    renderEvent: (event) =>
    {
      if (event.kind === 'activity')
      {
        activityText = formatEventText(event);
        // Unref'd, so the line never keeps the process alive.
        timer ??= setInterval(drawNextFrame, FRAME_INTERVAL_MS).unref();
        drawLineAfter('');

        return;
      }

      if (activityText === null)
      {
        plain.renderEvent(event);

        return;
      }

      drawLineAfter(`${LINE_START}${ERASE_TO_LINE_END}${formatEventLine(event)}`);
    },
    close: close,
    renderOutcome: (outcome, updateNotice) =>
    {
      close();
      plain.renderOutcome(outcome, updateNotice);
    },
  };
};
