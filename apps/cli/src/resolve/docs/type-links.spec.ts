import type { TypeUse } from '@rattlebell/contract/contracts-document';

import type { LinkedText } from './type-links.ts';

import { buildSpecTypeUse } from '@rattlebell/contracts-comparison/contracts.fixtures';
import { describe, expect, it } from 'vitest';

import { recordedDocuments } from '../../testing/recorded-documents.ts';
import { formatTypeDeclaration, listDeclaredTypeUses } from './declaration-text.ts';
import { linkTypes } from './type-links.ts';

const typePaths = new Set(['acme::Square', 'acme::codec::Error', 'acme::Shape']);

// The text with each link as [word](path), and the other types behind it.
const describeLinks = (linked: LinkedText): string =>
{
  const text = linked.parts.map((part) => part.typePath === null ? part.text : `[${part.text}](${part.typePath})`);

  return [text.join(''), ...linked.otherTypePaths].join(' + ');
};

type LinkCase = {
  title: string;
  text: string;
  uses: TypeUse[];
  linked: string;
};

describe('linkTypes', () =>
{
  it.each<LinkCase>([
    {
      title: 'links each word that names a type, within another type too',
      text: 'pub fn f(a: &Square, b: Vec<Square>) -> Result<(), codec::Error>',
      uses: [
        buildSpecTypeUse('&Square', '&acme::Square'),
        buildSpecTypeUse('Vec<Square>', 'alloc::vec::Vec<acme::Square>'),
        buildSpecTypeUse('Result<(), codec::Error>', 'core::result::Result<(), acme::codec::Error>'),
      ],
      linked:
        'pub fn f(a: &[Square](acme::Square), b: Vec<[Square](acme::Square)>) -> Result<(), codec::[Error](acme::codec::Error)>',
    },
    {
      title: 'links no type of another crate with the same last name',
      text: 'fn f(a: fmt::Error, b: Error)',
      uses: [buildSpecTypeUse('fmt::Error', 'core::fmt::Error'), buildSpecTypeUse('Error', 'acme::codec::Error')],
      linked: 'fn f(a: fmt::Error, b: [Error](acme::codec::Error))',
    },
    {
      title: 'tells two types with one last name within one use',
      text: 'fn f(a: Pair<Error, fmt::Error>)',
      uses: [buildSpecTypeUse('Pair<Error, fmt::Error>', 'acme::Pair<acme::codec::Error, core::fmt::Error>')],
      linked: 'fn f(a: Pair<[Error](acme::codec::Error), fmt::Error>)',
    },
    {
      title: 'links no word an alias leaves in doubt',
      text: 'fn f(a: Outcome<Error>)',
      uses: [buildSpecTypeUse('Outcome<Error>', 'core::result::Result<core::fmt::Error, acme::codec::Error>')],
      linked: 'fn f(a: Outcome<Error>) + acme::codec::Error',
    },
    {
      title: 'names a type that an alias, an import, or a receiver hides beside the text',
      text: 'fn f(&self, a: Side) -> Failure',
      uses: [
        buildSpecTypeUse(null, '&acme::Shape'),
        buildSpecTypeUse('Side', 'acme::Square'),
        buildSpecTypeUse('Failure', 'acme::codec::Error'),
      ],
      linked: 'fn f(&self, a: Side) -> Failure + acme::Shape + acme::Square + acme::codec::Error',
    },
    {
      title: 'links no name of a function, a parameter, a lifetime, or a variant',
      text: "fn Square(Square: &'Square Square)",
      uses: [buildSpecTypeUse("&'Square Square", '&acme::Square')],
      linked: "fn Square(Square: &'Square [Square](acme::Square))",
    },
    {
      title: 'links the value of a variant and not its name, nor a word of logic',
      text: `pub enum Shape {
    Error,
    Square(Square),
    Other { Error: Error },
    ghost Square: { Square < { Error } },
    Shape,
}`,
      uses: [buildSpecTypeUse('Square', 'acme::Square'), buildSpecTypeUse('Error', 'acme::codec::Error')],
      linked: `pub enum Shape {
    Error,
    Square([Square](acme::Square)),
    Other { Error: [Error](acme::codec::Error) },
    ghost Square: { Square < { Error } },
    Shape,
}`,
    },
  ])('$title', (testCase) =>
  {
    expect(describeLinks(linkTypes({ text: testCase.text, uses: testCase.uses, typePaths: typePaths })))
      .toBe(testCase.linked);
  });

  it('links the types of a recorded signature and a recorded declaration', () =>
  {
    const { shapes, base64 } = recordedDocuments;
    const paint = shapes.functions.find((entry) => entry.name === 'paint');
    const config = base64.types.find((type) => type.path.endsWith('::Config'));

    expect(describeLinks(linkTypes({
      text: paint?.signature ?? '',
      uses: [...(paint?.parameters.flatMap(({ type }) => type ?? []) ?? []), ...(paint ? [paint.resultType] : [])],
      typePaths: new Set(shapes.types.map((type) => type.path)),
    }))).toBe(
      'pub fn paint(shape: [Square](acme__shapes::Square), paint: [Paint](acme__shapes::Paint)) -> [Square](acme__shapes::Square)',
    );
    expect(describeLinks(linkTypes({
      text: config === undefined ? '' : formatTypeDeclaration(config),
      uses: config === undefined ? [] : listDeclaredTypeUses(config),
      typePaths: new Set(base64.types.map((type) => type.path)),
    }))).toBe(`pub struct Config {
    pub alphabet: [Alphabet](rattlebell__base64::alphabet::Alphabet),
    pub padded: bool,
}`);
  });

  it('keeps each plain span together across Unicode text, a qualifier and whitespace around a field name', () =>
  {
    const path = 'acme::Δ';
    const linked = linkTypes({
      text: 'fn 測る(Δ \n  : &m::Δ) -> Δ\t',
      uses: [buildSpecTypeUse('m::Δ', path), buildSpecTypeUse('Δ', path)],
      typePaths: new Set([path]),
    });

    expect(linked).toEqual({
      parts: [
        { text: 'fn 測る(Δ \n  : &m::', typePath: null },
        { text: 'Δ', typePath: path },
        { text: ') -> ', typePath: null },
        { text: 'Δ', typePath: path },
        { text: '\t', typePath: null },
      ],
      otherTypePaths: [],
    });
  });

  it('counts an ambiguous name against both types and keeps the remaining types in order of use', () =>
  {
    const text = 'fn f(x: Square) -> Shape';
    const linked = linkTypes({
      text: text,
      uses: [
        buildSpecTypeUse('Square', 'Pair<a::Square, b::Square>'),
        buildSpecTypeUse('Shape', 'acme::Shape'),
        buildSpecTypeUse(null, 'b::Square'),
        buildSpecTypeUse(null, 'acme::Extra'),
      ],
      typePaths: new Set(['acme::Extra', 'acme::Shape', 'b::Square', 'a::Square']),
    });

    expect(linked).toEqual({
      parts: [
        { text: 'fn f(x: Square) -> ', typePath: null },
        { text: 'Shape', typePath: 'acme::Shape' },
      ],
      otherTypePaths: ['a::Square', 'b::Square', 'acme::Extra'],
    });
  });

  it('keeps a single plain span for a foreign type and no span for an empty text', () =>
  {
    const params = { uses: [buildSpecTypeUse('Square', 'other::Square')], typePaths: typePaths };

    expect(linkTypes({ ...params, text: 'Vec<Square>' })).toEqual({
      parts: [{ text: 'Vec<Square>', typePath: null }],
      otherTypePaths: [],
    });
    expect(linkTypes({ ...params, text: '' })).toEqual({ parts: [], otherTypePaths: [] });
  });

  it.each(['', ' ', '::', '<<<}}}', 'a Square :::: Square\r\n\t"', '{'.repeat(300_000), 'Square<'.repeat(100_000)])(
    'gives any text back unchanged',
    (text) =>
    {
      const linked = linkTypes({
        text: text,
        uses: [buildSpecTypeUse('Square', 'acme::Square')],
        typePaths: typePaths,
      });

      expect(linked.parts.map((part) => part.text).join('') === text).toBe(true);
    },
  );

  it.each(['a', 'a::', 'a, ', '<', '>', '{', ': {', ' ', '\u{1F600}', 'Square, '])(
    'reads a megabyte of %j in linear time',
    { timeout: 15_000 },
    (part) =>
    {
      const text = part.repeat(Math.ceil(1024 * 1024 / part.length));
      const linked = linkTypes({ text: text, uses: [buildSpecTypeUse(text, text)], typePaths: typePaths });

      expect(linked.parts.map((linkedPart) => linkedPart.text).join('') === text).toBe(true);
    },
  );
});
