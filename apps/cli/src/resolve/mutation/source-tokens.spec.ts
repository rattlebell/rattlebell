import { describe, expect, it } from 'vitest';

import type { SourceToken } from './source-tokens.ts';

import { readBodyTokens } from './source-tokens.ts';

const listTexts = (tokens: SourceToken[]): string[] =>
{
  return tokens.flatMap((token) =>
  {
    if (token.kind === 'group')
    {
      return [token.opener, ...listTexts(token.items)];
    }

    return [token.kind === 'logic' ? 'LOGIC' : token.text];
  });
};

describe('readBodyTokens', () =>
{
  it.each([
    ['a /* x /* } */ y */ <<= b // }\n', 'a <<= b'],
    [String.raw`f("}\"", b'}', '\'', r#"}"}"#, r"\")`, String.raw`f ( "}\"" , b'}' , '\'' , r#"}"}"# , r"\"`],
    [`'scan: loop { r#type; }`, `'scan : loop { r#type ;`],
    ['0..=9 1.5e-3 2. pair.0.first 1.max(0x1fu8)', '0 ..= 9 1.5e-3 2. pair . 0 . first 1 . max ( 0x1fu8'],
    // AnTT has comments, texts, and names of its own, whose braces close nothing.
    [`prove! { {- } -} "}" b'}' a--b -- }\n };`, 'prove ! LOGIC ;'],
    ['g() -> u8 requires io { a } ensures* { b } { 1 }', 'g ( -> u8 requires io LOGIC ensures * LOGIC { 1'],
    ['g() ghost n: { a } ghost { b }', 'g ( ghost n : LOGIC ghost LOGIC'],
    ['fn g() -> Vec<u8> total_if { a } { }', 'fn g ( -> Vec < u8 > total_if LOGIC {'],
    ['|x| panics_only_if { a } { x }', '| x | panics_only_if LOGIC { x'],
    // An ordinary name where no clause can follow.
    ['if spec { 1 } let a = always { b: 2 };', 'if spec { 1 let a = always { b : 2 ;'],
  ])('reads %j', (code, texts) =>
  {
    expect(listTexts(readBodyTokens(`{ ${code} }`)?.items ?? []).join(' ')).toBe(texts);
  });

  it.each(['{ ( }', '{ (] }', '{ } }', '{ } { }', 'a', '', '{ /* }', '{ prove! { }', '{ " }'])(
    'answers null for %j',
    (text) =>
    {
      expect(readBodyTokens(text)).toBeNull();
    },
  );
});
