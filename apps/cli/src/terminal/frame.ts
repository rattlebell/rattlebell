import { styleText } from 'node:util';

import type { StageCell } from './animations.ts';

// The column at the right edge stays free, so the cursor after the line never waits there for a wrap.
const FREE_COLUMN_COUNT = 1;

// A line break or a tab in the text would take the line off its one row.
const WHITESPACE_RUN_EXPRESSION = /\s+/gu;

// The text of the live line at one tick: the stage, then the text of the activity, held to one row: each run of
// whitespace in the text is one blank, and the frame is clipped to the columns of the screen. A glyph of the stage is
// one cell wide, and the text is ASCII by the schemas of the names and the versions it holds, so a length is a width.
export const formatLiveFrame = (params: {
  cells: StageCell[];
  text: string;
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
  const text = ` ${rowText}`.slice(0, Math.max(0, width - params.cells.length));

  return `${stage.join('')}${text}`;
};
