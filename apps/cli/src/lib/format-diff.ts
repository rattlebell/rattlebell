import type { DiffEntry } from 'node:util';

import { diff } from 'node:util';

const CONTEXT_LINES = 3;
// The comparison can take quadratic space. Work in windows and resume at the last match so an inserted
// line never forces otherwise identical lines to come and go at every window boundary.
const WINDOW_LINES = 256;

// Keep each ending with its line. In particular, "x" and "x\n" are different lines.
const splitLines = (content: Uint8Array): string[] =>
{
  return Buffer.from(content).toString('utf8').match(/[^\n]*\n|[^\n]+$/gu) ?? [];
};

// In diff(actual, expected), 1 stands for a line of actual alone, -1 for a line of expected alone.
const listEdits = (before: string[], after: string[]): DiffEntry[] =>
{
  const edits: DiffEntry[] = [];
  let oldIndex = 0;
  let newIndex = 0;
  let oldStart = 0;
  let newStart = 0;

  // Deletions precede insertions even in a change that spans several windows.
  const appendChange = (): void =>
  {
    if (oldStart === oldIndex && newStart === newIndex)
    {
      return;
    }

    for (const line of before.slice(oldStart, oldIndex))
    {
      edits.push([1, line]);
    }

    for (const line of after.slice(newStart, newIndex))
    {
      edits.push([-1, line]);
    }
  };

  const appendMatch = (line: string): void =>
  {
    appendChange();
    edits.push([0, line]);
    oldIndex += 1;
    newIndex += 1;
    oldStart = oldIndex;
    newStart = newIndex;
  };

  while (oldIndex < before.length || newIndex < after.length)
  {
    const same = before[oldIndex];

    if (same !== undefined && same === after[newIndex])
    {
      appendMatch(same);
      continue;
    }

    const oldLines = before.slice(oldIndex, oldIndex + WINDOW_LINES);
    const newLines = after.slice(newIndex, newIndex + WINDOW_LINES);
    const window = diff(oldLines, newLines);
    const lastMatch = window.findLastIndex(([operation]) => operation === 0);

    for (const [index, [operation, line]] of window.entries())
    {
      if (lastMatch >= 0 && index > lastMatch)
      {
        break;
      }

      if (operation === 0)
      {
        appendMatch(line);
      }
      else if (operation === 1)
      {
        oldIndex += 1;
      }
      else
      {
        newIndex += 1;
      }
    }
  }

  appendChange();
  return edits;
};

type Hunk = {
  start: number;
  end: number;
  // Counts of lines before the hunk in the two texts.
  before: number;
  after: number;
};

// Merge changes whose context would overlap or touch.
const listHunks = (edits: DiffEntry[]): Hunk[] =>
{
  const hunks: Hunk[] = [];
  let before = 0;
  let after = 0;

  for (const [index, [operation]] of edits.entries())
  {
    if (operation !== 0)
    {
      const start = Math.max(0, index - CONTEXT_LINES);
      const end = Math.min(edits.length, index + CONTEXT_LINES + 1);
      const last = hunks.at(-1);

      if (last !== undefined && start <= last.end)
      {
        last.end = end;
      }
      else
      {
        const context = index - start;
        hunks.push({ start: start, end: end, before: before - context, after: after - context });
      }
    }

    before += operation === -1 ? 0 : 1;
    after += operation === 1 ? 0 : 1;
  }

  return hunks;
};

// An empty range names the line before it. Every other range starts at its first line.
const formatRange = (offset: number, count: number): string =>
{
  if (count === 0)
  {
    return `${offset},0`;
  }

  return count === 1 ? String(offset + 1) : `${offset + 1},${count}`;
};

const formatLine = ([operation, text]: DiffEntry): string =>
{
  const mark = operation === 0 ? ' ' : operation === 1 ? '-' : '+';

  return mark + (text.endsWith('\n') ? text : `${text}\n\\ No newline at end of file\n`);
};

const formatPath = (path: string): string =>
{
  return /[\s"\\]/u.test(path) ? JSON.stringify(path) : path;
};

export const formatSourceDiff = (change: {
  path: string;
  content: Uint8Array;
  formattedContent: Uint8Array;
}): string =>
{
  const before = splitLines(change.content);
  const after = splitLines(change.formattedContent);
  let suffix = 0;

  // Keep the common ending even if a large replacement moves it past the end of a window.
  while (suffix < before.length && suffix < after.length && before.at(-suffix - 1) === after.at(-suffix - 1))
  {
    suffix += 1;
  }

  const end = before.length - suffix;
  const edits = listEdits(before.slice(0, end), after.slice(0, after.length - suffix));

  for (const line of before.slice(end, end + CONTEXT_LINES))
  {
    edits.push([0, line]);
  }

  const hunks = listHunks(edits);

  if (hunks.length === 0)
  {
    return '';
  }

  const parts = [`--- ${formatPath('a/' + change.path)}\n+++ ${formatPath('b/' + change.path)}\n`];

  for (const hunk of hunks)
  {
    const lines = edits.slice(hunk.start, hunk.end);
    const oldRange = formatRange(hunk.before, lines.filter(([operation]) => operation !== -1).length);
    const newRange = formatRange(hunk.after, lines.filter(([operation]) => operation !== 1).length);

    parts.push(`@@ -${oldRange} +${newRange} @@\n`, lines.map(formatLine).join(''));
  }

  return parts.join('');
};
