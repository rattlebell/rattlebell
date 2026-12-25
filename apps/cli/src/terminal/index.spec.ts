import { PassThrough } from 'node:stream';

import { describe, expect, it } from 'vitest';

import type { AskPerson } from '../command.ts';
import type { RecordedTerminalOutput } from '../testing/terminal-output.ts';
import type { TerminalInput, TerminalScreen } from './index.ts';
import type { TerminalRenderer } from './render.ts';

import { buildRecordedTerminalOutput } from '../testing/terminal-output.ts';
import { createAskPerson, createTerminalRenderer, pickRenderMode } from './index.ts';

const screen: TerminalScreen = { getColumns: () => 80, hasColors: true };
const screenWithoutWidth: TerminalScreen = { getColumns: () => 0, hasColors: true };

describe('pickRenderMode', () =>
{
  it.each<
    { title: string; isJson: boolean; screen: TerminalScreen | null; env: Record<string, string>; kind: string; }
  >([
    { title: 'a terminal', isJson: false, screen: screen, env: {}, kind: 'live' },
    { title: 'a pipe or a file', isJson: false, screen: null, env: {}, kind: 'plain' },
    { title: 'a terminal that tells no width', isJson: false, screen: screenWithoutWidth, env: {}, kind: 'plain' },
    { title: '--json on a terminal', isJson: true, screen: screen, env: {}, kind: 'json' },
    { title: '--json into a pipe', isJson: true, screen: null, env: {}, kind: 'json' },
    { title: 'a dumb terminal', isJson: false, screen: screen, env: { TERM: 'dumb' }, kind: 'plain' },
    { title: 'another TERM', isJson: false, screen: screen, env: { TERM: 'xterm-256color' }, kind: 'live' },
    { title: 'CI on a terminal', isJson: false, screen: screen, env: { CI: 'true' }, kind: 'plain' },
    { title: 'a CI that names no CI', isJson: false, screen: screen, env: { CI: 'false' }, kind: 'live' },
    {
      title: 'RATTLEBELL_ANIMATION=off',
      isJson: false,
      screen: screen,
      env: { RATTLEBELL_ANIMATION: 'off' },
      kind: 'plain',
    },
    {
      title: 'RATTLEBELL_ANIMATION=OFF',
      isJson: false,
      screen: screen,
      env: { RATTLEBELL_ANIMATION: 'OFF' },
      kind: 'plain',
    },
    {
      title: 'RATTLEBELL_ANIMATION=on',
      isJson: false,
      screen: screen,
      env: { RATTLEBELL_ANIMATION: 'on' },
      kind: 'live',
    },
    { title: 'NO_COLOR, which stills no line', isJson: false, screen: screen, env: { NO_COLOR: '1' }, kind: 'live' },
  ])('answers $kind for $title', (example) =>
  {
    const mode = pickRenderMode({ isJson: example.isJson, screen: example.screen, env: example.env });

    expect(mode.kind).toBe(example.kind);
  });

  it('hands the screen to the live mode', () =>
  {
    expect(pickRenderMode({ isJson: false, screen: screen, env: {} })).toEqual({ kind: 'live', screen: screen });
  });
});

type SpecQuestion = {
  askPerson: AskPerson | null;
  renderer: TerminalRenderer;
  recorded: RecordedTerminalOutput;
};

const setUpSpecQuestion = (params: {
  isJson: boolean;
  screen: TerminalScreen | null;
  input: TerminalInput | null;
  env: Record<string, string>;
}): SpecQuestion =>
{
  const recorded = buildRecordedTerminalOutput();
  const renderer = createTerminalRenderer({
    isJson: params.isJson,
    screen: params.screen,
    env: params.env,
    output: recorded.output,
    seed: 0,
  });

  return {
    askPerson: createAskPerson({ ...params, renderer: renderer }),
    renderer: renderer,
    recorded: recorded,
  };
};

const buildSpecInput = (text: string): TerminalInput =>
{
  const stream = new PassThrough();
  stream.write(text);

  return { openStream: () => stream };
};

describe('createAskPerson', () =>
{
  it.each<
    {
      title: string;
      isJson: boolean;
      screen: TerminalScreen | null;
      input: TerminalInput | null;
      env: Record<string, string>;
    }
  >([
    { title: 'under --json', isJson: true, screen: screen, input: buildSpecInput(''), env: {} },
    { title: 'in CI', isJson: false, screen: screen, input: buildSpecInput(''), env: { CI: 'true' } },
    { title: 'with stderr in a file', isJson: false, screen: null, input: buildSpecInput(''), env: {} },
    { title: 'with a pipe on stdin', isJson: false, screen: screen, input: null, env: {} },
  ])('is null $title', (testCase) =>
  {
    expect(setUpSpecQuestion(testCase).askPerson).toBeNull();
  });

  it('asks on a dumb terminal, which shows plain lines', () =>
  {
    const question = setUpSpecQuestion({
      isJson: false,
      screen: screen,
      input: buildSpecInput(''),
      env: { TERM: 'dumb' },
    });

    expect(question.askPerson).not.toBeNull();
  });

  it('closes the live line, writes the question without its control characters, and answers each line', async () =>
  {
    const question = setUpSpecQuestion({
      isJson: false,
      screen: screen,
      input: buildSpecInput('yes\nno\n'),
      env: {},
    });
    question.renderer.renderEvent({ kind: 'activity', label: 'Working', progress: null });

    expect(await question.askPerson?.('Go \x1b[2Jon?')).toBe('yes');
    expect(question.recorded.stderr.slice(-2)).toEqual(['\r\x1b[K', 'Go on?\n']);
    expect(await question.askPerson?.('And on?')).toBe('no');
    expect(question.recorded.stderr.at(-1)).toBe('And on?\n');
  });
});
