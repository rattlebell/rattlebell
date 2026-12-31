import type { OfferedClause, OfferedType } from '@rattlebell/contract/contracts-document';

import { buildSpecEnum, buildSpecField, buildSpecStruct } from '@rattlebell/contract/contracts-document.fixtures';
import { foundClauseSchema } from '@rattlebell/contract/routes/search';
import { describe, expect, it } from 'vitest';

import { recordedDocuments } from '../../testing/recorded-documents.ts';
import { formatClause, formatTypeDeclaration } from './declaration-text.ts';

const allDocuments = Object.values(recordedDocuments);

const findType = (path: string): OfferedType =>
{
  const type = allDocuments.flatMap((document) => document.types).find((entry) => entry.path === path);

  if (type === undefined)
  {
    throw new Error(`No recorded document lists ${path}.`);
  }

  return type;
};

const findClauses = (path: string): OfferedClause[] =>
{
  return allDocuments.flatMap((document) => document.functions).find((entry) => entry.path === path)?.clauses ?? [];
};

const PAIR_PATH = 'acme__shapes::Pair';

describe('formatClause', () =>
{
  it('writes a clause with its name and one without', () =>
  {
    const clauses = [
      ...findClauses('acme__shapes::Shape::width'),
      ...findClauses('acme__shapes::half'),
    ];

    expect(clauses.map(formatClause)).toEqual([
      'ensures positive { result ≥ 1 }',
      'requires { length ≤ 100 }',
      'ensures { result ≤ length }',
    ]);
  });

  it('keeps the indents of a clause of several lines to one another', () =>
  {
    expect(findClauses('rattlebell__checksum::adler32::Adler32::update').map(formatClause)[1]).toBe(`ensures streams {
    (message : List ℕ) → self.old ≡ specs.adler32_sums message
        → self.new ≡ specs.adler32_sums (message ++ data.now)
}`);
    expect(findClauses('<rattlebell__hex::codec::DecodeError as std::fmt::Display>::fmt').map(formatClause)[0])
      .toBe(`ensures {
    elim (shows self.now) [
        None ↦ ⊤
      | Some text ↦ specs.fmt.WritesSome (λ it. Some it) (λ _. Some false) text f.old f.new result
    ]
}`);
  });

  it('marks a clause on raw memory as Rattle does', () =>
  {
    const rawClauses = findClauses('acme__shapes::Shape::width').map((clause) =>
    {
      return { ...clause, isAboutRawMemory: true };
    });

    expect(rawClauses.map(formatClause)).toEqual(['ensures* positive { result ≥ 1 }']);
  });

  it('writes a clause without its place and without a word on raw memory as one whose place is unknown', () =>
  {
    const clause = foundClauseSchema.parse({
      keyword: 'ensures',
      name: null,
      text: 'a\n        → b\n            → c',
    });

    expect(formatClause(clause)).toBe('ensures {\n    a\n    → b\n        → c\n}');
    expect(formatClause({ ...clause, place: null, isAboutRawMemory: false })).toBe(formatClause(clause));
  });
});

describe('formatTypeDeclaration', () =>
{
  it('writes the variants of an enum', () =>
  {
    expect(formatTypeDeclaration(findType('acme__shapes::Paint'))).toBe(`pub enum Paint {
    Plain,
    Striped(Side),
    Mixed { first: Side, second: Side },
}`);
  });

  it('writes the generics of a struct', () =>
  {
    expect(formatTypeDeclaration(findType('acme__shapes::Grid'))).toBe(`pub struct Grid<T, const WIDTH: usize> {
    pub cells: [T; WIDTH],
}`);
  });

  it('writes what holds of each value, and says that there are private fields', () =>
  {
    expect(formatTypeDeclaration(findType('rattlebell__checksum::adler32::Adler32'))).toBe(`pub struct Adler32 {
    // private fields
    ghost reduced: { byte_sum < specs.adler32_modulus × prefix_sum < specs.adler32_modulus },
}

impl Model for Adler32 {
    ghost Value = { specs.Adler32Sums };
}`);
  });

  it.each([
    { title: 'a struct without a field', type: buildSpecStruct({ path: PAIR_PATH }), text: 'pub struct Pair;' },
    {
      title: 'a tuple, with the resolved type where the source writes none',
      type: buildSpecStruct({
        path: PAIR_PATH,
        fields: [buildSpecField('0', 'u32'), { name: '1', type: { written: null, resolved: 'bool' } }],
      }),
      text: 'pub struct Pair(pub u32, pub bool);',
    },
    {
      title: 'a tuple with a private value by the positions of the public ones',
      type: buildSpecStruct({ path: PAIR_PATH, fields: [buildSpecField('1', 'u32')], hasPrivateFields: true }),
      text: 'pub struct Pair {\n    pub 1: u32,\n    // private fields\n}',
    },
    { title: 'an enum without a variant', type: buildSpecEnum({ path: PAIR_PATH }), text: 'pub enum Pair {}' },
    {
      title: 'logic of several lines, and the generics of a model',
      type: buildSpecStruct({
        path: PAIR_PATH,
        generics: [{ kind: 'type', name: 'T' }, { kind: 'const', name: 'N', type: 'usize' }],
        ghostFields: [{ name: 'sorted', text: 'a\n        ∧ b' }],
        model: 'List T',
      }),
      text: `pub struct Pair<T, const N: usize> {
    ghost sorted: {
        a
        ∧ b
    },
}

impl<T, const N: usize> Model for Pair<T, N> {
    ghost Value = { List T };
}`,
    },
  ])('writes $title', (testCase) =>
  {
    expect(formatTypeDeclaration(testCase.type)).toBe(testCase.text);
  });
});
