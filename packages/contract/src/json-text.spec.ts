import { describe, expect, it } from 'vitest';

import { parseJsonText } from './json-text.ts';

describe('parseJsonText', () =>
{
  it('gives the value of a JSON text, null among them', () =>
  {
    expect(parseJsonText('{"name":"rattle_json"}')).toEqual({ name: 'rattle_json' });
    expect(parseJsonText('null')).toBeNull();
  });

  it('gives undefined for a text that is no JSON', () =>
  {
    expect(parseJsonText('{"name":')).toBeUndefined();
    expect(parseJsonText('')).toBeUndefined();
  });
});
