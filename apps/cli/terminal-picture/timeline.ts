import { stripTerminalControls } from '../src/terminal/terminal-controls.ts';

export type RecordedWrite = {
  // Since the start of the command, and in a timeline since the start of the loop.
  atMs: number;
  text: string;
};

export type RecordedCommand = {
  // What the person types.
  line: string;
  writes: RecordedWrite[];
  durationMs: number;
};

export type Timeline = {
  writes: RecordedWrite[];
  durationMs: number;
};

// Erases the screen and the rows that scrolled off it, and sets the cursor to the first cell.
const CLEAR_SCREEN = '\x1b[2J\x1b[3J\x1b[H';
const PROMPT = '$ ';

const PROMPT_PAUSE_MS = 500;
const TYPED_CHUNK_LENGTH = 3;
const TYPED_CHUNK_MS = 90;
const ENTER_PAUSE_MS = 300;

const COMMAND_MAX_MS = 4000;
const WRITE_WINDOW_MS = 100;

// The person reads the last thing a command writes, its outcome, for a time that grows with its length.
const READING_BASE_MS = 1600;
const READING_MS_PER_CHARACTER = 6;
const READING_MAX_MS = 5000;
const LAST_SCREEN_EXTRA_MS = 1500;

const buildTypedWrites = (line: string): RecordedWrite[] =>
{
  const chunkCount = Math.ceil(line.length / TYPED_CHUNK_LENGTH);

  return Array.from({ length: chunkCount }, (_, index) =>
  {
    const start = index * TYPED_CHUNK_LENGTH;

    return {
      atMs: PROMPT_PAUSE_MS + index * TYPED_CHUNK_MS,
      text: line.slice(start, start + TYPED_CHUNK_LENGTH),
    };
  });
};

// A window opens with the first write after the one before it closed.
const joinWritesOfOneWindow = (writes: RecordedWrite[]): RecordedWrite[] =>
{
  const joined: RecordedWrite[] = [];

  for (const write of writes)
  {
    const last = joined.at(-1);

    if (last !== undefined && write.atMs - last.atMs < WRITE_WINDOW_MS)
    {
      last.text += write.text;
    }
    else
    {
      joined.push({ atMs: write.atMs, text: write.text });
    }
  }

  return joined;
};

const measureReadingMs = (command: RecordedCommand): number =>
{
  const outcomeText = stripTerminalControls(command.writes.at(-1)?.text ?? '');

  return Math.min(READING_MAX_MS, READING_BASE_MS + outcomeText.length * READING_MS_PER_CHARACTER);
};

const buildCommandTimeline = (command: RecordedCommand): Timeline =>
{
  const typedWrites = buildTypedWrites(command.line);
  const startMs = PROMPT_PAUSE_MS + typedWrites.length * TYPED_CHUNK_MS + ENTER_PAUSE_MS;
  const playedMs = Math.min(COMMAND_MAX_MS, command.durationMs);
  const scale = command.durationMs === 0 ? 1 : playedMs / command.durationMs;
  const playedWrites = joinWritesOfOneWindow(command.writes.map((write) =>
  {
    return { atMs: write.atMs * scale, text: write.text };
  }));

  return {
    writes: [
      { atMs: 0, text: `${CLEAR_SCREEN}${PROMPT}` },
      ...typedWrites,
      { atMs: startMs, text: '\n' },
      ...playedWrites.map((write) => ({ atMs: startMs + write.atMs, text: write.text })),
    ],
    durationMs: startMs + playedMs + measureReadingMs(command),
  };
};

// The commands one after the other, each on a screen of its own, in the time a person needs to follow them.
export const buildTimeline = (commands: RecordedCommand[]): Timeline =>
{
  const writes: RecordedWrite[] = [];
  let endMs = 0;

  for (const command of commands)
  {
    const startMs = endMs;
    const timeline = buildCommandTimeline(command);

    writes.push(...timeline.writes.map((write) => ({ atMs: startMs + write.atMs, text: write.text })));
    endMs += timeline.durationMs;
  }

  return { writes: writes, durationMs: endMs + LAST_SCREEN_EXTRA_MS };
};
