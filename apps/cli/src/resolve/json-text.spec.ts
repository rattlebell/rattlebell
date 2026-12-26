import { describe, expect, it } from 'vitest';

import { formatJsonFileText, parseJsonText } from './json-text.ts';

describe('formatJsonFileText', () =>
{
  it('indents by two spaces and ends with a newline', () =>
  {
    expect(formatJsonFileText({ a: [1], b: null })).toBe(`{
  "a": [
    1
  ],
  "b": null
}
`);
  });
});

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
});
