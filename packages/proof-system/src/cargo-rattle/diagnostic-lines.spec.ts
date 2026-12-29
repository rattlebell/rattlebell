import { describe, expect, it } from 'vitest';

import { findUnknownInternalCrateName, readPlaceLine } from './diagnostic-lines.ts';

describe('readPlaceLine', () =>
{
  it.each([' --> src/lib.rt:84:9', '   --> src/lib.rt:84:9'])('reads the place of the line "%s"', (line) =>
  {
    expect(readPlaceLine(line)).toEqual({ file: 'src/lib.rt', line: 84, column: 9 });
  });

  it.each(['--> src/lib.rt:84:9', ' --> src/lib.rt:84', '84 |  --> src/lib.rt:84:9', ''])(
    'answers null for the line "%s"',
    (line) =>
    {
      expect(readPlaceLine(line)).toBeNull();
    },
  );
});

describe('findUnknownInternalCrateName', () =>
{
  it('answers the internal crate the compiler says is not in scope', () =>
  {
    expect(findUnknownInternalCrateName('nothing named `acme__http___frame` is in scope')).toBe('acme__http___frame');
  });

  it.each([
    { title: 'a function that is not in scope', message: 'nothing named `missing` is in scope' },
    { title: 'a package that is not in scope', message: 'nothing named `acme__http` is in scope' },
    { title: 'a type error that quotes a type', message: 'expected `u8`, found `Frame`' },
    {
      title: 'a type error that quotes the words of the other one',
      message: 'expected `u8`, found "nothing named `acme__http___frame` is in scope"',
    },
    {
      title: 'a missing item of an internal crate in reach',
      message: 'nothing named `encode` is in `acme__http___frame`',
    },
  ])('answers null for $title', ({ message }) =>
  {
    expect(findUnknownInternalCrateName(message)).toBeNull();
  });
});
