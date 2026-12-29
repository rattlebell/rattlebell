import { describe, expect, it } from 'vitest';

import { blankCommentsAndTexts, listCodeTokens } from './source-text.ts';

describe('listCodeTokens', () =>
{
  it('reads every character into one token, with its place', () =>
  {
    const text = 'fn f() ensures { a } { \'x\' } // end\n/* open';
    const tokens = listCodeTokens(text);

    expect(tokens.map((token) => token.text).join('')).toBe(text);
    expect(tokens.every((token) => text.slice(token.start, token.end) === token.text)).toBe(true);
    expect(tokens.filter((token) => token.kind !== 'gap').map((token) => `${token.kind} ${token.text}`)).toEqual([
      'word fn',
      'word f',
      'sign (',
      'sign )',
      'word ensures',
      'logic { a }',
      'sign {',
      `text 'x'`,
      'sign }',
      'comment // end',
      'comment /* open',
    ]);
  });

  it.each(['/* a /* b */', '"a', 'r#"a"', 'ensures { a', 'ensures { {- }', `'`])('reads %j to its end', (text) =>
  {
    const tokens = listCodeTokens(text);

    expect(tokens.at(-1)?.end).toBe(text.length);
    expect(tokens.map((token) => token.isClosed)).toEqual([...tokens.slice(1).map(() => true), false]);
  });
});

describe('blankCommentsAndTexts', () =>
{
  it.each([
    ['a // name\nb', 'a  \nb'],
    ['a /* x /* name */ y\nname */ b', 'a  \n  b'],
    ['a("x\\"name", b\'n\', \'\\\'\', r"\\", name)', 'a( ,  ,  ,  , name)'],
    ['r#"name"# r##"name"#"## name', '    name'],
    ['\'name: loop { break \'name; }', ' : loop { break  ; }'],
    ['r#name $name', 'r#name $name'],
    // In the logic of a clause the rules are those of AnTT.
    ['fn f() ensures { name -- name }\n} {}', 'fn f() ensures { name  \n} {}'],
    ['prove! { {- name {- name -} -} name }', 'prove! {   name }'],
    ['f(ghost n: { name } = { name -- name\n})', 'f(ghost n: { name } = { name  \n})'],
  ])('keeps the code of %j', (text, code) =>
  {
    expect(blankCommentsAndTexts(text, 'rattle')).toBe(code);
  });

  it.each([
    ['-- name\nuse name', ' \nuse name'],
    ['a--name «--name» n\' b\'x\' "-- \\" name', 'a--name «--name» n\'    '],
    // Two hyphens hide no end of a block, and a text ends with its line.
    ['{- name -- -} name "name\nname', '  name  \nname'],
    ['{- name {- -}\nname', ' \n '],
    ['name // name', 'name // name'],
  ])('keeps the logic of %j', (text, code) =>
  {
    expect(blankCommentsAndTexts(text, 'antt')).toBe(code);
  });

  it.each(['rattle', 'antt'] as const)('reads a literal of twenty million characters in %s', (language) =>
  {
    expect(blankCommentsAndTexts(`"${'a'.repeat(20_000_000)}" name`, language)).toBe('  name');
  });
});
