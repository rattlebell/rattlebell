import { describe, expect, it } from 'vitest';

import type { RecordedCommand, Timeline } from './timeline.ts';

import { buildTimeline } from './timeline.ts';

const CLEAR_SCREEN = '\x1b[2J\x1b[3J\x1b[H';

const buildCommand = (overrides: Partial<RecordedCommand> = {}): RecordedCommand =>
{
  return { line: 'bell check', writes: [{ atMs: 200, text: 'Done\n' }], durationMs: 200, ...overrides };
};

const findWriteMs = (timeline: Timeline, text: string): number =>
{
  const write = timeline.writes.find((candidate) => candidate.text === text);

  if (write === undefined)
  {
    throw new Error(`The timeline holds no write of ${text}.`);
  }

  return write.atMs;
};

describe('buildTimeline', () =>
{
  it('types the command behind a prompt, a few characters at a time, and then plays its writes', () =>
  {
    const timeline = buildTimeline([buildCommand()]);

    expect(timeline.writes.map((write) => write.text)).toEqual([
      `${CLEAR_SCREEN}$ `,
      'bel',
      'l c',
      'hec',
      'k',
      '\n',
      'Done\n',
    ]);
    expect(timeline.writes[0]?.atMs).toBe(0);
    expect(findWriteMs(timeline, 'Done\n') - findWriteMs(timeline, '\n')).toBe(200);
  });

  it('gives each command a cleared screen, in the order of time', () =>
  {
    const timeline = buildTimeline([buildCommand(), buildCommand({ line: 'bell ls' })]);
    const times = timeline.writes.map((write) => write.atMs);

    expect(timeline.writes.filter((write) => write.text.startsWith(CLEAR_SCREEN))).toHaveLength(2);
    expect(times).toEqual(times.toSorted((first, second) => first - second));
    expect(timeline.durationMs).toBeGreaterThan(times.at(-1) ?? 0);
  });

  it('plays a command that ran longer than 4 s in 4 s', () =>
  {
    const timeline = buildTimeline([
      buildCommand({
        writes: [{ atMs: 6000, text: 'half' }, { atMs: 12_000, text: 'end' }],
        durationMs: 12_000,
      }),
    ]);
    const startMs = findWriteMs(timeline, '\n');

    expect(findWriteMs(timeline, 'half') - startMs).toBeCloseTo(2000);
    expect(findWriteMs(timeline, 'end') - startMs).toBeCloseTo(4000);
  });

  it('joins the writes of one window of 100 ms after the scaling', () =>
  {
    const timeline = buildTimeline([
      buildCommand({
        writes: [
          { atMs: 0, text: 'a' },
          { atMs: 150, text: 'b' },
          { atMs: 250, text: 'c' },
          { atMs: 8000, text: 'd' },
        ],
        durationMs: 8000,
      }),
    ]);

    expect(timeline.writes.slice(-3).map((write) => write.text)).toEqual(['ab', 'c', 'd']);
  });

  it('leaves more time to read a longer outcome, up to 5 s', () =>
  {
    const measureDuration = (text: string): number =>
    {
      return buildTimeline([buildCommand({ writes: [{ atMs: 200, text: text }] })]).durationMs;
    };

    expect(measureDuration('x'.repeat(400))).toBeGreaterThan(measureDuration('x'.repeat(100)));
    expect(measureDuration('x'.repeat(4000))).toBe(measureDuration('x'.repeat(2000)));
    expect(measureDuration('\x1b[32mDone\x1b[39m')).toBe(measureDuration('Done'));
  });
});
