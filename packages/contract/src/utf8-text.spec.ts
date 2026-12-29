import { describe, expect, it } from 'vitest';

import { decodeUtf8Text } from './utf8-text.ts';

describe('decodeUtf8Text', () =>
{
  it('decodes valid UTF-8 text', () =>
  {
    expect(decodeUtf8Text(new TextEncoder().encode('fn main() {}\né'))).toBe('fn main() {}\né');
  });

  it('keeps a byte order mark in the text', () =>
  {
    expect(decodeUtf8Text(Uint8Array.of(0xef, 0xbb, 0xbf, 0x61))).toBe('\uFEFFa');
  });

  it.each([
    { case: 'a continuation byte alone', bytes: Uint8Array.of(0x80) },
    { case: 'a sequence cut short', bytes: Uint8Array.of(0xe2, 0x82) },
    { case: 'a byte UTF-8 never uses', bytes: Uint8Array.of(0xff) },
  ])('returns null for $case', (testCase) =>
  {
    expect(decodeUtf8Text(testCase.bytes)).toBeNull();
  });
});
