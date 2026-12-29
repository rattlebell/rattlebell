import { describe, expect, it } from 'vitest';

import { findRepeatedJsonKey } from './project-json.ts';

describe('findRepeatedJsonKey', () =>
{
  it('lets each object use the same name, also inside an array and beside braces in strings', () =>
  {
    const text = JSON.stringify({ a: [{ a: '": { }' }, { a: 'a', b: '\\' }] });

    expect(findRepeatedJsonKey(text)).toBeNull();
  });

  it('names the lines of the keys, even where the colon starts a later line', () =>
  {
    expect(findRepeatedJsonKey('{\r"key"\r: {"key": 0},\r"key"\r: 1}')).toBe('the key "key" appears on lines 2 and 4');
  });

  it('compares decoded names in a single object and names a line once', () =>
  {
    expect(findRepeatedJsonKey('[{"x":0},{"x":1,"\\u0078":2}]')).toBe('the key "x" appears twice on line 1');
  });

  it('keeps a name on one line and never treats it as an inherited key', () =>
  {
    expect(findRepeatedJsonKey('{"toString":1,"a\\nb":1,"a\\nb":2}')).toBe('the key "a b" appears twice on line 1');
  });
});
