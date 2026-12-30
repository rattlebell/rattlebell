import type { FunctionStrength } from '@rattlebell/contract/strength-command';

import { describe, expect, it } from 'vitest';

import { keepOwnStrengthMarks } from './strength-marks.ts';

const path = 'crates/codec/src/lib.rt';
const marked = (name: string, line: number): FunctionStrength => ({
  verdict: 'loose',
  name: name,
  place: { path: path, line: line, column: 1 },
  markedLoose: 'a choice',
  total: false,
  witness: { inputs: '', first: 'result = false', second: 'result = true' },
});

describe('keepOwnStrengthMarks', () =>
{
  it('takes a reason only for its own function, even on a line with two functions', () =>
  {
    const source = [
      '// strength: loose: a choice',
      'pub fn left() -> bool { true } pub fn right() -> bool { false }',
    ].join('\n');
    const left = marked('left', 2);
    const right = marked('right', 2);
    const unmarked = { ...left, markedLoose: null };

    expect(keepOwnStrengthMarks([right, left, unmarked], new Map([[path, source]]))).toEqual([
      { ...right, markedLoose: null },
      left,
      unmarked,
    ]);
  });

  it('keeps the same reason given separately, also for a method with docs and an attribute', () =>
  {
    const source = [
      'impl Byte {',
      '    // strength: loose: a choice',
      '    /// One possibility.',
      '    #[total]',
      '    pub fn first(&self) -> bool { true }',
      '    // strength: loose: a choice',
      '    pub fn second(&self) -> bool { false }',
      '}',
    ].join('\r\n');
    const entries = [marked('Byte::first', 5), marked('Byte::second', 7)];

    expect(keepOwnStrengthMarks(entries, new Map([[path, source]]))).toEqual(entries);
  });

  it.each([
    ['// strength: loose: a choice', 'fn other() {}'],
    ['// strength: loose: a choice', 'const SOME: bool = true;'],
    ['/*', '// strength: loose: a choice', '*/'],
    ['const NOTE: &str = r#"', '// strength: loose: a choice', '"#;'],
    ['fn other() {} // strength: loose: a choice'],
    ['// strength: loose: a different choice'],
  ].map((lines) => ({ lines: lines })))('leaves out the reason from $lines', ({ lines }) =>
  {
    const source = [...lines, 'pub fn choose() -> bool { true }'].join('\n');
    const entry = marked('choose', lines.length + 1);

    expect(keepOwnStrengthMarks([entry], new Map([[path, source]]))).toEqual([{ ...entry, markedLoose: null }]);
  });
});
