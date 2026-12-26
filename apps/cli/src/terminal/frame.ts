import { styleText } from 'node:util';

import type { StageCell } from './animations.ts';

import { formatElapsedTime } from '../lib/format-duration.ts';

// The column at the right edge stays free, so the cursor after the line never waits there for a wrap.
const FREE_COLUMN_COUNT = 1;

// A line break or a tab in the text would take the line off its one row.
const WHITESPACE_RUN_EXPRESSION = /\s+/gu;

// A step that ends at once shows no time.
const ELAPSED_MIN_MS = 1000;

// The text of the live line at one tick: the stage, then the text of the activity and the seconds it runs, held to one
// row: each run of whitespace in the text is one blank, and the frame is clipped to the columns of the screen. A glyph
// of the stage is one cell wide, and the text is ASCII by the schemas of the names and the versions it holds, so a length
// is a width.
export const formatLiveFrame = (params: {
  cells: StageCell[];
  text: string;
  elapsedMs: number;
  columns: number;
  hasColors: boolean;
}): string =>
{
  const width = Math.max(0, params.columns - FREE_COLUMN_COUNT);
  const stage = params.cells.slice(0, width).map((cell) =>
  {
    if (cell.color === null || !params.hasColors)
    {
      return cell.glyph;
    }

    // The caller decides by hasColors, so styleText asks no stream of its own.
    return styleText(cell.color, cell.glyph, { validateStream: false });
  });
  const rowText = params.text.replace(WHITESPACE_RUN_EXPRESSION, ' ');
  const elapsedText = params.elapsedMs < ELAPSED_MIN_MS ? '' : `  ${formatElapsedTime(params.elapsedMs)}`;
  const text = ` ${rowText}${elapsedText}`.slice(0, Math.max(0, width - params.cells.length));

  return `${stage.join('')}${text}`;
};
