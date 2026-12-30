import { describe, expect, it, vi } from 'vitest';

import { createCharacterReader } from './source-position.ts';

const path = 'src/lib.rt';

describe('createCharacterReader', () =>
{
  it.each([
    { before: '    ', character: 4 },
    { before: '\t東é', character: 3 },
    { before: '/* 😀 */ ', character: 9 },
    { before: 'a\u0301👩‍🔬', character: 7 },
  ])('counts UTF-16 units in $before before the finding', async ({ before, character }) =>
  {
    const read = createCharacterReader(() => Promise.resolve(`// 😀\r\n${before}missing()\r\n`));

    expect(await read({ path: path, line: 2, column: [...before].length + 1 })).toBe(character);
  });

  it('reads a file once for concurrent findings and starts afresh for a new run', async () =>
  {
    const load = vi.fn((name: string) => Promise.resolve(name === path ? '😀x\n💡😀' : '01'));
    const read = createCharacterReader(load);

    expect(
      await Promise.all([
        read({ path: path, line: 2, column: 3 }),
        read({ path: path, line: 1, column: 2 }),
        read({ path: 'src/other.rt', line: 1, column: 2 }),
      ]),
    ).toEqual([4, 2, 1]);
    expect(load).toHaveBeenCalledTimes(2);
    load.mockResolvedValue('ab');
    expect(await createCharacterReader(load)({ path: path, line: 1, column: 2 })).toBe(1);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('needs no file for the first character', async () =>
  {
    const load = vi.fn(() => Promise.resolve('text'));

    expect(await createCharacterReader(load)({ path: path, line: 5, column: 1 })).toBe(0);
    expect(load).not.toHaveBeenCalled();
  });

  it('keeps the original offset when the file or line is gone', async () =>
  {
    const load = vi.fn(() => Promise.reject(new Error('File gone.')));
    const read = createCharacterReader(load);
    const place = { path: path, line: 4, column: 7 };

    expect(await read(place)).toBe(6);
    expect(await read(place)).toBe(6);
    expect(load).toHaveBeenCalledTimes(1);
    expect(await createCharacterReader(() => Promise.resolve('😀'))(place)).toBe(6);
  });
});
