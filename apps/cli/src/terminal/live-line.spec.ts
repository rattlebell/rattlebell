import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandEvent, CommandOutput } from '../command.ts';
import type { HeadlessTerminalOutput } from '../testing/terminal-output.ts';
import type { TerminalRenderer } from './render.ts';

import { buildHeadlessTerminalOutput, buildRecordedTerminalOutput } from '../testing/terminal-output.ts';
import { STAGE_WIDTH } from './animations.ts';
import { createLiveRenderer } from './live-line.ts';
import { createPlainRenderer } from './render.ts';

const SPEC_SEED = 0.37;

const resolving: CommandEvent = { kind: 'activity', label: 'Resolving dependencies', progress: null };
const downloading: CommandEvent = { kind: 'activity', label: 'Downloading', progress: { done: 1, total: 2 } };
const notice: CommandEvent = { kind: 'notice', text: 'A notice.' };
const firstCompilerLine: CommandEvent = { kind: 'compiler-output', stream: 'stderr', line: 'compiling one' };
const secondCompilerLine: CommandEvent = { kind: 'compiler-output', stream: 'stdout', line: 'compiling two' };

const outcome: BellResult<CommandOutput> = {
  success: true,
  value: { result: null, text: 'Built the app.', exitStatus: 0 },
};

type SpecRun = {
  terminal: HeadlessTerminalOutput;
  renderer: TerminalRenderer;
};

const buildSpecRun = (columns: number): SpecRun =>
{
  const terminal = buildHeadlessTerminalOutput({ columns: columns, hasColors: true });
  const renderer = createLiveRenderer({ output: terminal.output, screen: terminal.screen, seed: SPEC_SEED });

  return { terminal: terminal, renderer: renderer };
};

const passOneSecond = (): void =>
{
  vi.advanceTimersByTime(1000);
};

describe('createLiveRenderer', () =>
{
  beforeEach(() =>
  {
    // The headless terminal reads its input on a timeout, which stays real.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  });

  afterEach(() =>
  {
    vi.useRealTimers();
  });

  it('shows an activity as one row, the stage and then its text', async () =>
  {
    const run = buildSpecRun(80);

    run.renderer.renderEvent(resolving);

    const rows = await run.terminal.readScreenRows();

    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveLength(STAGE_WIDTH + ' Resolving dependencies'.length);
    expect(rows[0]?.slice(STAGE_WIDTH)).toBe(' Resolving dependencies');
  });

  it('redraws the stage as the ticks pass, on the same row', async () =>
  {
    const run = buildSpecRun(80);

    run.renderer.renderEvent(resolving);

    const firstRows = await run.terminal.readScreenRows();

    passOneSecond();

    const laterRows = await run.terminal.readScreenRows();

    expect(laterRows).toHaveLength(1);
    expect(laterRows[0]?.slice(STAGE_WIDTH)).toBe(' Resolving dependencies');
    expect(laterRows[0]).not.toBe(firstRows[0]);
  });

  it('shows the next activity in the place of the one before, also a shorter one', async () =>
  {
    const run = buildSpecRun(80);

    run.renderer.renderEvent(resolving);
    passOneSecond();
    run.renderer.renderEvent(downloading);
    passOneSecond();

    const rows = await run.terminal.readScreenRows();

    expect(rows).toHaveLength(1);
    expect(rows[0]?.slice(STAGE_WIDTH)).toBe(' Downloading 1/2');
  });

  it('writes a notice and the lines of the compiler above the line, which stays the last row', async () =>
  {
    const run = buildSpecRun(80);

    run.renderer.renderEvent(resolving);
    run.renderer.renderEvent(notice);
    run.renderer.renderEvent(firstCompilerLine);
    passOneSecond();
    run.renderer.renderEvent(secondCompilerLine);

    const rows = await run.terminal.readScreenRows();

    expect(rows.slice(0, 3)).toEqual(['A notice.', 'compiling one', 'compiling two']);
    expect(rows).toHaveLength(4);
    expect(rows[3]?.slice(STAGE_WIDTH)).toBe(' Resolving dependencies');
  });

  it('shows an activity whose label holds escape sequences as its characters alone, so the row above stays', async () =>
  {
    const run = buildSpecRun(80);

    run.renderer.renderEvent(notice);
    run.renderer.renderEvent({ kind: 'activity', label: 'Compiling \x1b[1A\x1b[2Kapp\x07', progress: null });

    const rows = await run.terminal.readScreenRows();

    expect(rows).toHaveLength(2);
    expect(rows[0]).toBe('A notice.');
    expect(rows[1]?.slice(STAGE_WIDTH)).toBe(' Compiling app');
  });

  it('keeps an activity whose label holds a line break and a tab on one row', async () =>
  {
    const run = buildSpecRun(80);

    run.renderer.renderEvent({ kind: 'activity', label: 'Compiling\napp\tnow', progress: null });
    passOneSecond();

    const rows = await run.terminal.readScreenRows();

    expect(rows).toHaveLength(1);
    expect(rows[0]?.slice(STAGE_WIDTH)).toBe(' Compiling app now');
  });

  it.each([80, 20])(
    'leaves on %i columns what the plain renderer writes for the events that are no activity, and the outcome',
    async (columns) =>
    {
      const events = [resolving, notice, downloading, firstCompilerLine, resolving, secondCompilerLine];
      const run = buildSpecRun(columns);
      const recorded = buildRecordedTerminalOutput();
      const plain = createPlainRenderer(recorded.output);

      for (const event of events)
      {
        run.renderer.renderEvent(event);
        passOneSecond();

        if (event.kind !== 'activity')
        {
          plain.renderEvent(event);
        }
      }

      run.renderer.renderOutcome(outcome, null);
      plain.renderOutcome(outcome, null);

      const plainText = [...recorded.stderr, ...recorded.stdout].join('');

      expect(await run.terminal.readScreenRows()).toEqual(plainText.trimEnd().split('\n'));
    },
  );

  it('keeps an activity longer than the screen on one row', async () =>
  {
    const run = buildSpecRun(20);

    run.renderer.renderEvent({
      kind: 'activity',
      label: 'Uploading @acme/file_path 1.2.0, 2048 bytes',
      progress: null,
    });
    passOneSecond();

    const rows = await run.terminal.readScreenRows();

    expect(rows).toHaveLength(1);
    expect(rows[0]?.slice(STAGE_WIDTH)).toBe(' Upload');
  });

  it('erases the line when it closes without an outcome, and draws nothing after', async () =>
  {
    const run = buildSpecRun(80);

    run.renderer.renderEvent(resolving);
    passOneSecond();
    run.renderer.close();
    passOneSecond();

    expect(await run.terminal.readScreenRows()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('takes the line away for an outcome that no close came before, and draws nothing after', async () =>
  {
    const run = buildSpecRun(80);

    run.renderer.renderEvent(resolving);
    passOneSecond();
    run.renderer.renderOutcome(outcome, null);
    passOneSecond();

    expect(await run.terminal.readScreenRows()).toEqual(['Built the app.']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('writes the plain line alone and starts no timer while no activity stands', async () =>
  {
    const run = buildSpecRun(80);

    run.renderer.renderEvent(notice);

    expect(await run.terminal.readScreenRows()).toEqual(['A notice.']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('writes a frame as one text that begins and ends synchronized output, so no mode stays set', () =>
  {
    const recorded = buildRecordedTerminalOutput();
    const renderer = createLiveRenderer({
      output: recorded.output,
      screen: { getColumns: () => 80, hasColors: false },
      seed: SPEC_SEED,
    });

    renderer.renderEvent(resolving);
    passOneSecond();
    renderer.close();

    const frames = recorded.stderr.slice(0, -1);

    expect(frames.length).toBeGreaterThan(1);

    for (const frame of frames)
    {
      expect(frame.startsWith('\x1b[?2026h\r')).toBe(true);
      expect(frame.endsWith('\x1b[K\x1b[?2026l')).toBe(true);
    }

    expect(recorded.stderr.at(-1)).toBe('\r\x1b[K');
    expect(recorded.stdout).toEqual([]);
  });

  it('writes a line above the line and the line again as one text inside synchronized output', () =>
  {
    const recorded = buildRecordedTerminalOutput();
    const renderer = createLiveRenderer({
      output: recorded.output,
      screen: { getColumns: () => 80, hasColors: false },
      seed: SPEC_SEED,
    });

    renderer.renderEvent(resolving);
    renderer.renderEvent(notice);

    expect(recorded.stderr).toHaveLength(2);
    expect(recorded.stderr[1]?.startsWith('\x1b[?2026h\r\x1b[KA notice.\n\r')).toBe(true);
    expect(recorded.stderr[1]?.endsWith(' Resolving dependencies\x1b[K\x1b[?2026l')).toBe(true);
  });
});
