import { describe, expect, it } from 'vitest';

import { readCodePiece } from './code-text.ts';

const listPieces = (text: string): string[] =>
{
  const pieces: string[] = [];

  for (let piece = readCodePiece(text, 0); piece !== null; piece = readCodePiece(text, piece.end))
  {
    pieces.push(`${piece.kind} ${piece.text}`);
  }

  return pieces;
};

describe('readCodePiece', () =>
{
  it.each([
    ['', []],
    ['a / b: &T', ['plain a / b: &T']],
    ['a // "b\nc', ['plain a ', 'comment // "b', 'plain \nc']],
    ['a /* x /* " */ T */ b', ['plain a ', 'comment /* x /* " */ T */', 'plain  b']],
    ['a /* /* */ b', ['plain a ', 'comment /* /* */ b']],
    [String.raw`"a\" /*" b`, [String.raw`literal "a\" /*"`, 'plain  b']],
    // A raw text knows no escape, and ends with as many hashes as it starts with.
    [String.raw`r"\" b`, [String.raw`literal r"\"`, 'plain  b']],
    ['br#"a " b"# c', ['literal br#"a " b"#', 'plain  c']],
    ['b"a" c"b"', ['literal b"a"', 'plain  ', 'literal c"b"']],
    [String.raw`'a' b'\'' '\u{e9}'`, [
      "literal 'a'",
      'plain  ',
      String.raw`literal b'\''`,
      'plain  ',
      String.raw`literal '\u{e9}'`,
    ]],
    ["&'a T", ['plain &', "lifetime 'a", 'plain  T']],
    // A letter that ends a word marks no literal, and a raw name is none.
    ['ab"c" r#type', ['plain ab', 'literal "c"', 'plain  r#type']],
    ['a "b // c', ['plain a ', 'literal "b // c']],
    ['a r#"b" c', ['plain a ', 'literal r#"b" c']],
    ["a ' b", ["plain a ' b"]],
  ])('reads %j', (text, pieces) =>
  {
    expect(listPieces(text)).toEqual(pieces);
  });

  it.each(['"', "'", '/*', '/**/', 'r#', 'r#"', String.raw`'\u{`, 'b'])('reads a million times %j', (part) =>
  {
    const text = part.repeat(1_000_000);
    let end = 0;

    for (let piece = readCodePiece(text, 0); piece !== null; piece = readCodePiece(text, piece.end))
    {
      end = piece.end;
    }

    expect(end).toBe(text.length);
  });
});
