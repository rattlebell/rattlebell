import { describe, expect, it } from 'vitest';

import type { TerminalScreen } from './index.ts';

import { pickRenderMode } from './index.ts';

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
