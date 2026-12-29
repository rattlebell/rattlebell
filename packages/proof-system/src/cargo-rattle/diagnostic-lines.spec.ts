import { describe, expect, it } from 'vitest';

import { readPlaceLine } from './diagnostic-lines.ts';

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
