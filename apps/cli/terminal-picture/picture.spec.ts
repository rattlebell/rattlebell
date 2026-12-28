import { describe, expect, it } from 'vitest';

import type { ScreenRow } from '../src/testing/terminal-output.ts';
import type { PictureTheme, TimedScreen } from './picture.ts';

import { drawPicture, picturePalettes } from './picture.ts';

const MIN_CONTRAST = 4.5;

const themes: PictureTheme[] = ['light', 'dark'];

const buildRow = (text: string): ScreenRow =>
{
  return [{ column: 0, text: text, color: null }];
};

const drawSpecPicture = (screens: TimedScreen[], theme: PictureTheme = 'dark'): string =>
{
  return drawPicture({ screens: screens, durationMs: 1000, columns: 64, rowCount: 3, theme: theme });
};

const countMatches = (text: string, part: string): number =>
{
  return text.split(part).length - 1;
};

// The relative luminance of WCAG 2 for a color #rrggbb.
const measureLuminance = (color: string): number =>
{
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((start) =>
  {
    const channel = Number.parseInt(color.slice(start, start + 2), 16) / 255;

    return channel <= 0.040_45 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });

  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};

const measureContrast = (firstColor: string, secondColor: string): number =>
{
  const luminances = [measureLuminance(firstColor), measureLuminance(secondColor)];

  return (Math.max(...luminances) + 0.05) / (Math.min(...luminances) + 0.05);
};

describe('picturePalettes', () =>
{
  it.each(themes)('holds every text color of the %s theme readable on its background', (theme) =>
  {
    const palette = picturePalettes[theme];
    const unreadable = [...Object.entries(palette.colors), ['text', palette.text] as const].filter(([, color]) =>
    {
      return measureContrast(color, palette.background) < MIN_CONTRAST;
    });

    expect(unreadable).toEqual([]);
  });
});

describe('drawPicture', () =>
{
  it('shows a row for the interval it stands', () =>
  {
    const picture = drawSpecPicture([
      { atMs: 0, rows: [] },
      { atMs: 250, rows: [buildRow('first')] },
      { atMs: 500, rows: [buildRow('second')] },
    ]);

    expect(picture).toContain('0%{visibility:hidden}25%{visibility:visible}50%{visibility:hidden}');
    expect(picture).toContain('0%{visibility:hidden}50%{visibility:visible}}');
  });

  it('draws equal rows of neighboring screens once, and without an animation when they stand throughout', () =>
  {
    const picture = drawSpecPicture([
      { atMs: 0, rows: [buildRow('stays')] },
      { atMs: 500, rows: [buildRow('stays'), buildRow('comes')] },
    ]);

    expect(countMatches(picture, '>stays<')).toBe(1);
    expect(countMatches(picture, '@keyframes')).toBe(1);
  });

  it('hides all but the last screen where nothing is animated', () =>
  {
    const picture = drawSpecPicture([
      { atMs: 0, rows: [buildRow('first')] },
      { atMs: 500, rows: [buildRow('last')] },
    ]);

    expect(picture).toContain('.k0{visibility:hidden;animation-name:k0}');
    expect(picture).toContain('.k1{animation-name:k1}');
    expect(picture).toContain('@media (prefers-reduced-motion:reduce){g{animation:none!important}}');
  });

  it('sets each run at its column and splits it at a gap', () =>
  {
    const picture = drawSpecPicture([{
      atMs: 0,
      rows: [[{ column: 0, text: '  a b   c', color: null }, { column: 9, text: '∿~', color: 'greenBright' }]],
    }]);

    expect(picture).toContain('<tspan x="36.8" textLength="25.2" lengthAdjust="spacingAndGlyphs">a b</tspan>');
    expect(picture).toContain('<tspan x="87.2">c</tspan>');
    expect(picture).toContain('<tspan x="95.6 104" class="greenBright">∿~</tspan>');
  });

  it('escapes the text for XML', () =>
  {
    expect(drawSpecPicture([{ atMs: 0, rows: [buildRow('<a> & b')] }])).toContain('>&lt;a&gt; &amp; b</tspan>');
  });

  it('throws for a screen with more rows than it has room for', () =>
  {
    const rows = ['a', 'b', 'c', 'd'].map(buildRow);

    expect(() => drawSpecPicture([{ atMs: 0, rows: rows }])).toThrow('4 rows');
  });
});
