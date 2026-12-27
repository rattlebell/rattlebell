import { describe, expect, it } from 'vitest';

import { parseJsonText } from './json-text.ts';

describe('parseJsonText', () =>
{
  it('answers the value of a JSON text', () =>
  {
    expect(parseJsonText('{ "name": "lib", "versions": [1, 2] }')).toEqual({
      kind: 'json',
      value: { name: 'lib', versions: [1, 2] },
    });
  });

  it.each<{ title: string; text: string; }>([
    { title: 'a cut-off text', text: '{ "name": "lib",' },
    { title: 'an empty text', text: '' },
  ])('answers not-json with the syntax error for $title', (testCase) =>
  {
    const outcome = parseJsonText(testCase.text);

    expect(outcome.kind === 'not-json' && outcome.syntaxError).toMatch(/JSON/u);
  });

  it('answers the syntax error on one line, also where it quotes several', () =>
  {
    const outcome = parseJsonText('{ "name": x\nfix  Run }');

    expect(outcome.kind === 'not-json' && outcome.syntaxError).toMatch(/^.*x fix Run.*$/u);
  });
});
