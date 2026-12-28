import type { TerminalColor } from '../src/terminal/colors.ts';
import type { ScreenRow, ScreenRun } from '../src/testing/terminal-output.ts';

import { joinNeighbors } from '../src/lib/join-neighbors.ts';

export type TimedScreen = {
  // Since the start of the loop; the screen stands until the next one, and the last until the loop ends.
  atMs: number;
  rows: ScreenRow[];
};

export const pictureThemes = ['light', 'dark'] as const;

export type PictureTheme = (typeof pictureThemes)[number];

export type PicturePalette = {
  background: string;
  text: string;
  frame: string;
  titleBar: string;
  dots: [string, string, string];
  colors: Record<TerminalColor, string>;
};

export const picturePalettes: Record<PictureTheme, PicturePalette> = {
  light: {
    background: '#f1f6f8',
    text: '#0a0e17',
    frame: '#c3ced5',
    titleBar: '#e2eaee',
    dots: ['#c4664a', '#e0a06a', '#7fb399'],
    colors: {
      red: '#b3261e',
      green: '#25694a',
      yellow: '#96470f',
      magenta: '#9c4325',
      gray: '#4a5863',
      redBright: '#bd3328',
      greenBright: '#2a7350',
      yellowBright: '#8a5a08',
      magentaBright: '#a33d5c',
      cyanBright: '#1c667a',
      whiteBright: '#0a0e17',
    },
  },
  dark: {
    background: '#0a0e17',
    text: '#f1f6f8',
    frame: '#2c3846',
    titleBar: '#141b27',
    dots: ['#d87758', '#ea7a3c', '#9dc9b3'],
    colors: {
      red: '#f0655a',
      green: '#9dc9b3',
      yellow: '#ea7a3c',
      magenta: '#d87758',
      gray: '#9fb0bb',
      redBright: '#f58a7c',
      greenBright: '#b4dcc7',
      yellowBright: '#f3b586',
      magentaBright: '#e8a0b4',
      cyanBright: '#a5d3e0',
      whiteBright: '#ffffff',
    },
  },
};

const FONT_FAMILY = 'ui-monospace,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace';
const FONT_SIZE = 14;
const CELL_WIDTH = 8.4;
const ROW_HEIGHT = 20;
// From the top of a row to the line its letters stand on.
const BASELINE_OFFSET = 14.5;

const TITLE_BAR_HEIGHT = 30;
const PADDING_X = 20;
const PADDING_Y = 16;
const FRAME_RADIUS = 10;
const DOT_RADIUS = 5;
const DOT_GAP = 17;

const ASCII_EXPRESSION = /^[\x20-\x7e]+$/u;
const PIECE_EXPRESSION = /\S+(?: \S+)*/gu;

// What a row shows from one moment to another.
type StandingRow = {
  rowIndex: number;
  row: ScreenRow;
  startMs: number;
  endMs: number;
};

type Interval = {
  startMs: number;
  endMs: number;
  rows: StandingRow[];
};

const formatNumber = (value: number): string =>
{
  return String(Number(value.toFixed(3)));
};

const escapeXml = (text: string): string =>
{
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
};

const listStandingRows = (params: {
  screens: TimedScreen[];
  durationMs: number;
  rowIndex: number;
}): StandingRow[] =>
{
  const rowsByScreen = params.screens.map((screen, index): StandingRow =>
  {
    return {
      rowIndex: params.rowIndex,
      row: screen.rows[params.rowIndex] ?? [],
      startMs: screen.atMs,
      endMs: params.screens[index + 1]?.atMs ?? params.durationMs,
    };
  });
  const standingRows = joinNeighbors(rowsByScreen, (last, next) =>
  {
    return JSON.stringify(last.row) === JSON.stringify(next.row) ? { ...last, endMs: next.endMs } : null;
  });

  return standingRows.filter((standing) => standing.row.some((run) => run.text.trim() !== ''));
};

// Rows that come and go together share one keyframe.
const groupByInterval = (standingRows: StandingRow[]): Interval[] =>
{
  const rowsByInterval = Map.groupBy(
    standingRows.toSorted((first, second) => first.startMs - second.startMs),
    (standing) => `${standing.startMs} ${standing.endMs}`,
  );

  return [...rowsByInterval.values()].flatMap((rows): Interval[] =>
  {
    const first = rows[0];

    return first === undefined ? [] : [{ startMs: first.startMs, endMs: first.endMs, rows: rows }];
  });
};

// A run splits at each gap of two or more blanks.
const splitRun = (run: ScreenRun): ScreenRun[] =>
{
  return Array.from(run.text.matchAll(PIECE_EXPRESSION), (match) =>
  {
    return { column: run.column + match.index, text: match[0], color: run.color };
  });
};

const getColumnX = (column: number): number =>
{
  return PADDING_X + column * CELL_WIDTH;
};

// Holds each glyph to its cell in every font of the stack: a text of one font is stretched to its cells, and in a text
// whose glyphs may come from several fonts each glyph has a position of its own.
const formatPosition = (piece: ScreenRun): string =>
{
  const x = formatNumber(getColumnX(piece.column));

  if (piece.text.length === 1)
  {
    return `x="${x}"`;
  }

  if (ASCII_EXPRESSION.test(piece.text) || new Set(piece.text).size === 1)
  {
    const width = formatNumber(piece.text.length * CELL_WIDTH);

    return `x="${x}" textLength="${width}" lengthAdjust="spacingAndGlyphs"`;
  }

  const positions = Array.from(piece.text, (_, index) => formatNumber(getColumnX(piece.column + index)));

  return `x="${positions.join(' ')}"`;
};

const drawPiece = (piece: ScreenRun): string =>
{
  const colorClass = piece.color === null ? '' : ` class="${piece.color}"`;

  return `<tspan ${formatPosition(piece)}${colorClass}>${escapeXml(piece.text)}</tspan>`;
};

const drawRow = (standing: StandingRow): string =>
{
  const y = TITLE_BAR_HEIGHT + PADDING_Y + standing.rowIndex * ROW_HEIGHT + BASELINE_OFFSET;

  return `<text y="${formatNumber(y)}">${standing.row.flatMap(splitRun).map(drawPiece).join('')}</text>`;
};

const formatPercent = (atMs: number, durationMs: number): string =>
{
  return `${formatNumber((atMs / durationMs) * 100)}%`;
};

const buildIntervalRules = (params: { interval: Interval; name: string; durationMs: number; }): string =>
{
  const endsWithLoop = params.interval.endMs === params.durationMs;
  const steps = [
    params.interval.startMs === 0 ? '' : '0%{visibility:hidden}',
    `${formatPercent(params.interval.startMs, params.durationMs)}{visibility:visible}`,
    endsWithLoop ? '' : `${formatPercent(params.interval.endMs, params.durationMs)}{visibility:hidden}`,
  ];
  // Without its animation, only the last screen shows.
  const still = endsWithLoop ? '' : 'visibility:hidden;';

  return `.${params.name}{${still}animation-name:${params.name}}@keyframes ${params.name}{${steps.join('')}}`;
};

const drawInterval = (interval: Interval, name: string): string =>
{
  return `<g class="${name}">${interval.rows.map(drawRow).join('')}</g>`;
};

const drawWindow = (params: { width: number; height: number; palette: PicturePalette; }): string =>
{
  const frameWidth = params.width - 1;
  const straightWidth = frameWidth - 2 * FRAME_RADIUS;
  const corner = `a${FRAME_RADIUS} ${FRAME_RADIUS} 0 0 1`;
  const titleBarPath = `M.5 ${TITLE_BAR_HEIGHT}V${FRAME_RADIUS + 0.5}${corner} ${FRAME_RADIUS} -${FRAME_RADIUS}h${
    formatNumber(straightWidth)
  }${corner} ${FRAME_RADIUS} ${FRAME_RADIUS}V${TITLE_BAR_HEIGHT}z`;
  const frame = `x=".5" y=".5" width="${formatNumber(frameWidth)}" height="${params.height - 1}" rx="${FRAME_RADIUS}"`;
  const dots = params.palette.dots.map((color, index) =>
  {
    const x = PADDING_X + DOT_RADIUS + index * DOT_GAP;

    return `<circle cx="${x}" cy="${TITLE_BAR_HEIGHT / 2}" r="${DOT_RADIUS}" fill="${color}"/>`;
  });

  return [
    `<rect ${frame} fill="${params.palette.background}"/>`,
    `<path d="${titleBarPath}" fill="${params.palette.titleBar}"/>`,
    `<path d="M.5 ${TITLE_BAR_HEIGHT}h${formatNumber(frameWidth)}" stroke="${params.palette.frame}"/>`,
    `<rect ${frame} fill="none" stroke="${params.palette.frame}"/>`,
    ...dots,
  ].join('');
};

const buildStyle = (params: { palette: PicturePalette; durationMs: number; intervalRules: string[]; }): string =>
{
  const colorRules = Object.entries(params.palette.colors).map(([name, value]) => `.${name}{fill:${value}}`);

  return [
    `text{font:${FONT_SIZE}px ${FONT_FAMILY};fill:${params.palette.text}}`,
    ...colorRules,
    `g{animation:${formatNumber(params.durationMs / 1000)}s step-end infinite}`,
    ...params.intervalRules,
    '@media (prefers-reduced-motion:reduce){g{animation:none!important}}',
  ].join('\n');
};

// The screens as one SVG file that plays them in a loop, and shows the last one still to a person who asks for less
// motion.
export const drawPicture = (params: {
  screens: TimedScreen[];
  durationMs: number;
  columns: number;
  theme: PictureTheme;
  // What the picture shows, for a person who does not see it.
  title: string;
}): string =>
{
  const rowCount = Math.max(0, ...params.screens.map((screen) => screen.rows.length));
  const palette = picturePalettes[params.theme];
  const width = 2 * PADDING_X + params.columns * CELL_WIDTH;
  const height = TITLE_BAR_HEIGHT + 2 * PADDING_Y + rowCount * ROW_HEIGHT;
  const standingRows = Array.from({ length: rowCount }, (_, rowIndex) =>
  {
    return listStandingRows({ screens: params.screens, durationMs: params.durationMs, rowIndex: rowIndex });
  }).flat();
  const intervals = groupByInterval(standingRows).map((interval, index) =>
  {
    return { interval: interval, name: `k${index}` };
  });
  const intervalRules = intervals.map(({ interval, name }) =>
  {
    return buildIntervalRules({ interval: interval, name: name, durationMs: params.durationMs });
  });
  const size = `width="${formatNumber(width)}" height="${height}" viewBox="0 0 ${formatNumber(width)} ${height}"`;

  return `<svg xmlns="http://www.w3.org/2000/svg" ${size} role="img" aria-labelledby="title">
<title id="title">${escapeXml(params.title)}</title>
<style>
${buildStyle({ palette: palette, durationMs: params.durationMs, intervalRules: intervalRules })}
</style>
${drawWindow({ width: width, height: height, palette: palette })}
${intervals.map(({ interval, name }) => drawInterval(interval, name)).join('\n')}
</svg>
`;
};
