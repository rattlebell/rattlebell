import { describe, expect, it } from 'vitest';

import { readLogicPiece } from './logic-text.ts';

const listPieces = (text: string): string[] =>
{
  const pieces: string[] = [];

  for (let piece = readLogicPiece(text, 0); piece !== null; piece = readLogicPiece(text, piece.end))
  {
    const isOpen = piece.kind !== 'plain' && piece.kind !== 'bracket' && !piece.isClosed;

    pieces.push(`${isOpen ? 'open ' : ''}${piece.kind} ${piece.text}`);
  }

  return pieces;
};

describe('readLogicPiece', () =>
{
  it.each([
    ['', []],
    ['abs-b b\' - "', ["plain abs-b b' - ", 'open literal "']],
    ['f(x)⦃y⦄', ['plain f', 'bracket (', 'plain x', 'bracket )', 'bracket ⦃', 'plain y', 'bracket ⦄']],
    ['a{- ( {- " -} -}b', ['plain a', 'comment {- ( {- " -} -}', 'plain b']],
    ['a {- {- -}', ['plain a ', 'open comment {- {- -}']],
    ['-- a )\nb', ['comment -- a )', 'plain \nb']],
    ['a -- "\nb', ['plain a ', 'comment -- "', 'plain \nb']],
    // Two hyphens inside a word are a part of its name.
    ['a--b', ['plain a--b']],
    ['ab-{--}b-[«--»]⦃⦄', [
      'plain ab-',
      'comment {--}',
      'plain b-',
      'bracket [',
      'marked-name «--»',
      'bracket ]',
      'bracket ⦃',
      'bracket ⦄',
    ]],
    ['({{- nested {- [ -} -}})', ['bracket (', 'bracket {', 'comment {- nested {- [ -} -}', 'bracket }', 'bracket )']],
    ["-b-b b'(' {-]", ['plain -b-b ', "literal b'('", 'plain  ', 'open comment {-]']],
    ['a --', ['plain a ', 'comment --']],
    [String.raw`"a\") (" b`, [String.raw`literal "a\") ("`, 'plain  b']],
    ['"a (\nb', ['open literal "a (', 'plain \nb']],
    ["b'('", ["literal b'('"]],
    [String.raw`x ≡ b'\''`, ['plain x ≡ ', String.raw`literal b'\''`]],
    // Behind another character of a name it is no byte.
    ["ab'('", ["plain ab'", 'bracket (', "plain '"]],
    ['x.«a (b»', ['plain x.', 'marked-name «a (b»']],
    ['«a (\nb', ['open marked-name «a (', 'plain \nb']],
    ["a\t-- (\n\tb'('\t", ['plain a\t', 'comment -- (', 'plain \n\t', "literal b'('", 'plain \t']],
  ])('reads %j', (text, pieces) =>
  {
    expect(listPieces(text)).toEqual(pieces);
  });

  it('reads a text of 4 MiB in one kind of piece', () =>
  {
    const length = 4 * 1024 * 1024;

    expect(listPieces('a'.repeat(length))).toHaveLength(1);
    expect(listPieces('ab-'.repeat(length / 4))).toHaveLength(1);
    expect(listPieces(`"${'a'.repeat(length)}"`)).toHaveLength(1);
  });
});
