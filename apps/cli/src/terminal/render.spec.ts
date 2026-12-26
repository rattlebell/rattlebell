import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandEvent, CommandOutput } from '../command.ts';

import { buildRecordedTerminalOutput } from '../testing/terminal-output.ts';
import { createJsonRenderer, createPlainRenderer, formatEventText } from './render.ts';

const success: BellResult<CommandOutput> = {
  success: true,
  value: { result: { name: 'file_path', version: '1.2.0' }, text: 'Added file_path 1.2.0.', exitStatus: 0 },
};

const failure: BellResult<CommandOutput> = {
  success: false,
  error: {
    code: 'not-found',
    message: 'The package file_path does not exist.',
    fix: 'Check the name with bell search.',
  },
};

describe('createPlainRenderer', () =>
{
  it('writes the text of a result on stdout', () =>
  {
    const recorded = buildRecordedTerminalOutput();

    createPlainRenderer(recorded.output).renderOutcome(success);

    expect(recorded.stdout).toEqual(['Added file_path 1.2.0.\n']);
    expect(recorded.stderr).toEqual([]);
  });

  it('writes nothing for a result whose text is empty', () =>
  {
    const recorded = buildRecordedTerminalOutput();

    createPlainRenderer(recorded.output).renderOutcome({
      success: true,
      value: { result: null, text: '', exitStatus: 0 },
    });

    expect(recorded.stdout).toEqual([]);
    expect(recorded.stderr).toEqual([]);
  });

  it('writes an error with its fix block on stderr', () =>
  {
    const recorded = buildRecordedTerminalOutput();

    createPlainRenderer(recorded.output).renderOutcome(failure);

    expect(recorded.stdout).toEqual([]);
    expect(recorded.stderr.join('')).toBe(`The package file_path does not exist.

Fix prompt for an agent:
Check the name with bell search.
`);
  });

  it.each<{ event: CommandEvent; line: string; }>([
    { event: { kind: 'notice', text: 'The token is stored.' }, line: 'The token is stored.\n' },
    {
      event: { kind: 'device-code', userCode: 'ABCD-1234', verificationUrl: 'https://rattlebell.com/device' },
      line: 'Open https://rattlebell.com/device and enter the code ABCD-1234.\n',
    },
    {
      event: { kind: 'activity', label: 'Downloading', progress: { done: 2, total: 5 } },
      line: 'Downloading 2/5\n',
    },
    { event: { kind: 'compiler-output', stream: 'stderr', line: 'compiled core' }, line: 'compiled core\n' },
  ])('writes the $event.kind event as a line on stderr', (example) =>
  {
    const recorded = buildRecordedTerminalOutput();

    createPlainRenderer(recorded.output).renderEvent(example.event);

    expect(recorded.stderr).toEqual([example.line]);
    expect(recorded.stdout).toEqual([]);
  });

  it('writes a text from outside with no escape sequence and no control character but its tabs and line breaks', () =>
  {
    const recorded = buildRecordedTerminalOutput();
    const renderer = createPlainRenderer(recorded.output);

    renderer.renderEvent({
      kind: 'compiler-output',
      stream: 'stderr',
      line: 'a\rb\x1b[2Kc\x1b]0;title\x07d\te\x1b[31mred\x1b[0m',
    });
    renderer.renderOutcome({
      success: false,
      error: { code: 'not-found', message: 'No\x1b[1A package.', fix: 'Check\x08 the name.' },
    });
    renderer.renderOutcome({
      success: true,
      value: { result: null, text: 'one\x1b[2J\ntwo\x9b1A', exitStatus: 0 },
    });

    expect(recorded.stderr).toEqual([
      'abcd\tered\n',
      `No package.

Fix prompt for an agent:
Check the name.
`,
    ]);
    expect(recorded.stdout).toEqual(['one\ntwo\n']);
  });

  it('writes nothing when it closes', () =>
  {
    const recorded = buildRecordedTerminalOutput();

    createPlainRenderer(recorded.output).close();

    expect(recorded).toMatchObject({ stdout: [], stderr: [] });
  });
});

describe('createJsonRenderer', () =>
{
  it('writes a result as one JSON object on stdout', () =>
  {
    const recorded = buildRecordedTerminalOutput();

    createJsonRenderer(recorded.output).renderOutcome(success);

    expect(recorded.stdout).toHaveLength(1);
    expect(JSON.parse(recorded.stdout[0] ?? '')).toEqual({ ok: true, result: { name: 'file_path', version: '1.2.0' } });
    expect(recorded.stderr).toEqual([]);
  });

  it('writes an error as one JSON object on stdout', () =>
  {
    const recorded = buildRecordedTerminalOutput();

    createJsonRenderer(recorded.output).renderOutcome(failure);

    expect(JSON.parse(recorded.stdout.join(''))).toEqual({
      ok: false,
      error: {
        code: 'not-found',
        message: 'The package file_path does not exist.',
        fix: 'Check the name with bell search.',
      },
    });
    expect(recorded.stderr).toEqual([]);
  });

  it.each<{ event: CommandEvent; line: string; }>([
    {
      event: { kind: 'activity', label: 'Downloading', progress: { done: 2, total: 5 } },
      line: '{"kind":"activity","label":"Downloading","progress":{"done":2,"total":5}}\n',
    },
    {
      event: { kind: 'compiler-output', stream: 'stderr', line: 'compiled core' },
      line: '{"kind":"compiler-output","stream":"stderr","line":"compiled core"}\n',
    },
  ])('writes the $event.kind event as one JSON line on stderr', (example) =>
  {
    const recorded = buildRecordedTerminalOutput();

    createJsonRenderer(recorded.output).renderEvent(example.event);

    expect(recorded.stderr).toEqual([example.line]);
    expect(recorded.stdout).toEqual([]);
  });
});

describe('formatEventText', () =>
{
  it('writes the label alone for an activity the command does not count', () =>
  {
    expect(formatEventText({ kind: 'activity', label: 'Resolving dependencies', progress: null })).toBe(
      'Resolving dependencies',
    );
  });

  it('writes the share that is done after the label', () =>
  {
    expect(formatEventText({ kind: 'activity', label: 'Downloading', progress: { done: 0, total: 3 } })).toBe(
      'Downloading 0/3',
    );
  });

  it('writes the label of an activity with no escape sequence and no control character', () =>
  {
    expect(formatEventText({ kind: 'activity', label: 'Compiling \x1b[1A\x1b[2Kapp\x07', progress: null })).toBe(
      'Compiling app',
    );
  });
});
