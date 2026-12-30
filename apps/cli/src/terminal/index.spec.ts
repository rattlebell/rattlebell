import { PassThrough } from 'node:stream';

import { describe, expect, it } from 'vitest';

import type { AskPerson } from '../command.ts';
import type { RecordedTerminalOutput } from '../testing/terminal-output.ts';
import type { TerminalInput, TerminalScreen } from './index.ts';
import type { TerminalRenderer } from './render.ts';

import { buildStatus } from '../output/blocks.ts';
import { buildRecordedTerminalOutput, buildSpecOutcome } from '../testing/terminal-output.ts';
import { canRedrawLine, createAskPerson, createTerminalRenderer, findPersonScreens } from './index.ts';

const screen: TerminalScreen = { getColumns: () => 80, hasColors: false };
const screenWithoutWidth: TerminalScreen = { getColumns: () => 0, hasColors: false };

describe('findPersonScreens', () =>
{
  it.each<{ title: string; isJson: boolean; env: Record<string, string>; isRead: boolean; }>([
    { title: 'a run at a terminal', isJson: false, env: {}, isRead: true },
    { title: 'a CI that names no CI', isJson: false, env: { CI: 'false' }, isRead: true },
    { title: 'a run in CI', isJson: false, env: { CI: 'true' }, isRead: false },
    { title: '--json', isJson: true, env: {}, isRead: false },
  ])('answers whether a person reads for $title', (example) =>
  {
    const screens = { stdout: screen, stderr: screen };

    expect(findPersonScreens({ isJson: example.isJson, screens: screens, env: example.env })).toEqual(
      example.isRead ? screens : { stdout: null, stderr: null },
    );
  });

  it('answers each stream by itself, since one can go to a file alone', () =>
  {
    expect(findPersonScreens({ isJson: false, screens: { stdout: null, stderr: screen }, env: {} })).toEqual({
      stdout: null,
      stderr: screen,
    });
  });
});

describe('canRedrawLine', () =>
{
  it.each<{ title: string; screen: TerminalScreen; env: Record<string, string>; canRedraw: boolean; }>([
    { title: 'a terminal', screen: screen, env: {}, canRedraw: true },
    { title: 'a terminal that tells no width', screen: screenWithoutWidth, env: {}, canRedraw: false },
    { title: 'a dumb terminal', screen: screen, env: { TERM: 'dumb' }, canRedraw: false },
    { title: 'another TERM', screen: screen, env: { TERM: 'xterm-256color' }, canRedraw: true },
    { title: 'RATTLEBELL_ANIMATION=off', screen: screen, env: { RATTLEBELL_ANIMATION: 'off' }, canRedraw: false },
    { title: 'RATTLEBELL_ANIMATION=OFF', screen: screen, env: { RATTLEBELL_ANIMATION: 'OFF' }, canRedraw: false },
    { title: 'RATTLEBELL_ANIMATION=on', screen: screen, env: { RATTLEBELL_ANIMATION: 'on' }, canRedraw: true },
    { title: 'NO_COLOR, which stills no line', screen: screen, env: { NO_COLOR: '1' }, canRedraw: true },
  ])('answers $canRedraw for $title', (example) =>
  {
    expect(canRedrawLine(example.screen, example.env)).toBe(example.canRedraw);
  });
});

describe('createTerminalRenderer', () =>
{
  it.each<{ title: string; isJson: boolean; env: Record<string, string>; stderr: string[]; }>([
    {
      title: 'a job of GitHub Actions',
      isJson: false,
      env: { CI: 'true', GITHUB_ACTIONS: 'true' },
      stderr: ['::warning::Never used\n'],
    },
    { title: 'another CI', isJson: false, env: { CI: 'true' }, stderr: [] },
    { title: '--json in a job of GitHub Actions', isJson: true, env: { GITHUB_ACTIONS: 'true' }, stderr: [] },
  ])('writes the annotations of an outcome only where GitHub Actions reads them: $title', (example) =>
  {
    const recorded = buildRecordedTerminalOutput();
    const renderer = createTerminalRenderer({
      isJson: example.isJson,
      screens: { stdout: null, stderr: null },
      env: example.env,
      output: recorded.output,
      call: { programName: 'bell', command: 'lint', isVerbose: false, platform: 'linux' },
      seed: 0,
    });

    renderer.renderOutcome(
      buildSpecOutcome({ exitStatus: 3, annotations: () => [{ level: 'warning', message: 'Never used' }] }),
    );

    expect(recorded.stderr).toEqual(example.stderr);
  });
});

type SpecQuestion = {
  askPerson: AskPerson | null;
  renderer: TerminalRenderer;
  recorded: RecordedTerminalOutput;
};

const setUpSpecQuestion = (params: {
  screen: TerminalScreen | null;
  input: TerminalInput | null;
  isPlain?: boolean;
}): SpecQuestion =>
{
  const recorded = buildRecordedTerminalOutput();
  const renderer = createTerminalRenderer({
    isJson: false,
    screens: { stdout: params.screen, stderr: params.screen },
    env: {},
    output: recorded.output,
    call: { programName: 'b', command: 'install', isVerbose: false, platform: 'linux' },
    seed: 0,
  });

  return {
    askPerson: createAskPerson({
      ...params,
      isPlain: params.isPlain ?? false,
      output: recorded.output,
      programName: 'b',
      renderer: renderer,
    }),
    renderer: renderer,
    recorded: recorded,
  };
};

const buildSpecInput = (text: string, isEnded = false): TerminalInput =>
{
  const stream = new PassThrough();
  stream.write(text);

  if (isEnded)
  {
    stream.end();
  }

  return { openStream: () => stream };
};

describe('createAskPerson', () =>
{
  it.each<{ title: string; screen: TerminalScreen | null; input: TerminalInput | null; }>([
    { title: 'where no person reads stderr', screen: null, input: buildSpecInput('') },
    { title: 'with a pipe on stdin', screen: screen, input: null },
  ])('is null $title', (testCase) =>
  {
    expect(setUpSpecQuestion(testCase).askPerson).toBeNull();
  });

  it('closes the live line, writes the question without its control characters, and answers each line', async () =>
  {
    const question = setUpSpecQuestion({ screen: screen, input: buildSpecInput('yes\nno\n') });
    question.renderer.renderEvent({ kind: 'activity', label: 'Working', progress: null });

    const blocks = [buildStatus({ state: 'attention', title: 'A \x1b[2Jchange' })];

    expect(await question.askPerson?.({ blocks: blocks, question: 'Go on? [Y/n]' })).toBe('yes');
    expect(question.recorded.stderr.slice(-2)).toEqual(['\r\x1b[K', '\n  ▲ A change\n\n  ? Go on? [Y/n] ']);
    expect(await question.askPerson?.({ blocks: blocks, question: null })).toBe('no');
    expect(question.recorded.stderr.at(-1)).toBe('\n  ▲ A change\n');
  });

  it('reads plain questions and their details on a color terminal, including one with no prompt', async () =>
  {
    const question = setUpSpecQuestion({
      screen: { ...screen, hasColors: true },
      input: buildSpecInput('yes\nno\n'),
      isPlain: true,
    });
    const blocks = [buildStatus({ state: 'attention', title: 'A \x1b[2Jchange', lines: ['One package'] })];

    expect(await question.askPerson?.({ blocks: blocks, question: 'Go on? [Y/n]' })).toBe('yes');
    expect(await question.askPerson?.({ blocks: blocks, question: null })).toBe('no');
    expect(question.recorded.stderr).toEqual([
      'warning  A change\n  One package\nGo on? [Y/n] ',
      'warning  A change\n  One package\n',
    ]);
  });

  it('answers null for an input that ends, and starts a new line behind the question', async () =>
  {
    const question = setUpSpecQuestion({ screen: screen, input: buildSpecInput('', true) });

    expect(await question.askPerson?.({ blocks: [], question: 'Go on?' })).toBeNull();
    expect(question.recorded.stderr).toEqual(['\n  ? Go on? ', '\n']);
  });
});
