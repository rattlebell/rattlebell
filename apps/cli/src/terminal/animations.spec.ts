import { describe, expect, it } from 'vitest';

import { animations, drawStage, pickAnimation, STAGE_WIDTH } from './animations.ts';

const SPEC_TICK_COUNT = 400;

const listTicks = (): number[] =>
{
  return Array.from({ length: SPEC_TICK_COUNT }, (_, tick) => tick);
};

describe('animations', () =>
{
  it.each(animations)('holds for $name only frames that fill the stage, one glyph a cell', (animation) =>
  {
    expect(animation.frames.length).toBeGreaterThan(0);

    for (const frame of animation.frames)
    {
      expect(Array.from(frame)).toHaveLength(STAGE_WIDTH);
      expect(frame).toHaveLength(STAGE_WIDTH);
    }
  });
});

describe('drawStage', () =>
{
  it.each(animations)('draws for $name the frame of the tick, and sparks on its blank cells alone', (animation) =>
  {
    for (const tick of listTicks())
    {
      const frame = animation.frames[Math.floor(tick / animation.frameTicks) % animation.frames.length] ?? '';
      const cells = drawStage({ animation: animation, tick: tick, seed: 0.37 });

      expect(cells).toHaveLength(STAGE_WIDTH);

      for (const [position, glyph] of Array.from(frame).entries())
      {
        if (glyph !== ' ')
        {
          expect(cells[position]).toEqual({ glyph: glyph, color: animation.colors[glyph] ?? null });
        }
      }
    }
  });

  it.each(animations)('lights sparks for $name at some tick and leaves cells blank at another', (animation) =>
  {
    const glyphs = listTicks().flatMap((tick) =>
    {
      return drawStage({ animation: animation, tick: tick, seed: 0.37 }).map((cell) => cell.glyph);
    });

    expect(glyphs).toContain('✦');
    expect(glyphs).toContain(' ');
  });

  it('draws the same cells for the same animation, tick, and seed', () =>
  {
    for (const animation of animations)
    {
      expect(drawStage({ animation: animation, tick: 41, seed: 0.62 })).toEqual(
        drawStage({ animation: animation, tick: 41, seed: 0.62 }),
      );
    }
  });

  it('scatters the sparks by the seed', () =>
  {
    const animation = pickAnimation(0);

    const drawRun = (seed: number): string =>
    {
      return listTicks().map((tick) =>
      {
        return drawStage({ animation: animation, tick: tick, seed: seed }).map((cell) => cell.glyph).join('');
      }).join('\n');
    };

    expect(drawRun(0.1)).not.toBe(drawRun(0.9));
  });
});

describe('pickAnimation', () =>
{
  it('reaches every animation, each over an equal share of the seeds', () =>
  {
    const picked = animations.map((_, index) =>
    {
      return pickAnimation((index + 0.5) / animations.length);
    });

    expect(picked).toEqual(animations);
    expect(pickAnimation(0)).toBe(animations[0]);
    expect(pickAnimation(0.999_999)).toBe(animations.at(-1));
  });

  it('throws for a seed outside its range', () =>
  {
    expect(() => pickAnimation(1)).toThrow('not a value from 0 up to 1');
  });
});
