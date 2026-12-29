import { describe, expect, it } from 'vitest';

import { listBodyChanges } from './mutation-operators.ts';

// Each as its original and its replacement.
const listChangeTexts = (body: string, resultType = 'geometry::Shape'): string[] | null =>
{
  return listBodyChanges(body, resultType)?.map((change) => `${change.original} -> ${change.replacement}`) ?? null;
};

describe('listBodyChanges', () =>
{
  it.each([
    ['u8', ['{ 0 }', '{ 1 }']],
    ['bool', ['{ false }', '{ true }']],
    ['()', ['{}']],
    ['core::option::Option<u8>', ['{ None }']],
    ['core::result::Result<(), std::fmt::Error>', ['{ Ok(()) }']],
    ['core::result::Result<u8, std::fmt::Error>', []],
    ['&str', ['{ "" }']],
    ['std::string::String', ['{ String::new() }']],
    ['alloc::vec::Vec<u8, alloc::alloc::Global>', ['{ Vec::new() }']],
  ])('replaces a body of the type %s', (resultType, replacements) =>
  {
    expect(listChangeTexts('{ a }', resultType)).toEqual(replacements.map((replacement) => `{ a } -> ${replacement}`));
  });

  it('replaces no body by itself', () =>
  {
    expect(listChangeTexts('{\n    false\n}', 'bool')).toEqual(['{\n    false\n} -> { true }']);
    expect(listChangeTexts('{}', '()')).toEqual([]);
  });

  it.each([
    ['a < b', ['< -> <=']],
    ['a >= b', ['>= -> >']],
    ['a % b ^ c', ['% -> /', '^ -> |']],
    ['a <<= b; ', ['a <<= b; -> ', '<<= -> >>=']],
    // Signs that are brackets, or take one operand.
    ['f::<A<B>>(&a, *b, -c, |x| x, |&y| y)', []],
    ['for x in y {} *a', ['for x in y {} -> ']],
    ['a..=b', []],
    // Numbers.
    ['[0x0f, 0xFF, 0b01, 1_000u64, 1.5, 1e3, 2., a.0]', [
      '0x0f -> 0x10',
      '0xFF -> 0x100',
      '0b01 -> 0b10',
      '1_000u64 -> 1001u64',
    ]],
    ['let [a, 7]: [u8; 2] = b;', ['7 -> 8']],
    // Conditions.
    ['if a < b { c } else { d }', ['a < b -> !(a < b)', '< -> <=']],
    ['if a == b { c } else { d }', ['== -> !=']],
    ['if !a { b } else { c }', ['!a -> (a)']],
    ['if!a { b } else { c }', ['!a -> (a)']],
    ['if !a && b { c } else { d }', ['!a && b -> !(!a && b)']],
    ['if let Some(3) = a { b } else { c }', ['3 -> 4']],
    ['if unsafe { a } { b } else if match c { _ => d } { e } else { f }', [
      'unsafe { a } -> !(unsafe { a })',
      'match c { _ => d } -> !(match c { _ => d })',
    ]],
    // Statements.
    ['a(); let b = c; return d;', ['a(); -> ']],
    [`'x: while a { break 'x; } b`, [`'x: while a { break 'x; } -> `, 'a -> !(a)']],
    ['if let A { b } = c { d } e', ['if let A { b } = c { d } -> ']],
    ['if a { b } else { c } match d {} loop {} e(); f', ['a -> !(a)', 'e(); -> ']],
    ['#[cold] a(); b(); c', ['b(); -> ']],
    // Items and logic.
    ['fn g(x: [u8; 4]) -> u8 { x + 1 } a(); b', ['a(); -> ']],
    ['prove! { a < 1 }; ghost b = { 2 }; c(); d', ['c(); -> ']],
    // Patterns.
    ['match a { 1 | B(2..=3) if c => d, _ => { e(); f } }', [
      '1 -> 2',
      '2 -> 3',
      '3 -> 4',
      'c -> !(c)',
      'e(); -> ',
    ]],
    ['matches!(a + b, 1 | 2 if c)', ['+ -> -', '1 -> 2', '2 -> 3', 'c -> !(c)']],
  ])('changes %j', (code, changes) =>
  {
    expect(listChangeTexts(`{ ${code} }`)).toEqual(changes);
  });

  it('answers null for a body it cannot read', () =>
  {
    expect(listChangeTexts('{ ( }')).toBeNull();
  });
});
