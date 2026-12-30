import { describe, expect, it } from 'vitest';

import { blankCommentsAndTexts, listCodeTokens } from './source-text.ts';

describe('listCodeTokens', () =>
{
  it('reads every character into one token, with its place', () =>
  {
    const text = "fn f() ensures { a } { 'x' } // end\n/* open";
    const tokens = listCodeTokens(text, '.rt');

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

  it.each([
    ['a // "b\nc', ['word a', 'comment // "b', 'word c']],
    ['a /* x /* " */ T */ b', ['word a', 'comment /* x /* " */ T */', 'word b']],
    [String.raw`"a\" /*" b`, [String.raw`text "a\" /*"`, 'word b']],
    // A raw text knows no escape, and ends with as many hashes as it starts with.
    [String.raw`r"\" b`, [String.raw`text r"\"`, 'word b']],
    ['br#"a " b"# c', ['text br#"a " b"#', 'word c']],
    ['cR##"abc"# "cd"## tail', ['text cR##"abc"# "cd"##', 'word tail']],
    ['b"a" c"b"', ['text b"a"', 'text c"b"']],
    [String.raw`'a' b'\'' '\u{e9}'`, ["text 'a'", String.raw`text b'\''`, String.raw`text '\u{e9}'`]],
    ["&'a T", ['sign &', "lifetime 'a", 'word T']],
    ["'label: value <<= 1usize; /* next */ b'x'", [
      "lifetime 'label",
      'sign :',
      'word value',
      'sign <<=',
      'number 1usize',
      'sign ;',
      'comment /* next */',
      "text b'x'",
    ]],
    // A letter that ends a word marks no literal, and a raw name is none.
    ['ab"c" r#type', ['word ab', 'text "c"', 'word r#type']],
    ["ÉT 'É", ['word ÉT', "lifetime 'É"]],
  ])('reads each kind of token in %j', (text, tokens) =>
  {
    const readTokens = listCodeTokens(text, '.rs').filter((token) => token.kind !== 'gap');

    expect(readTokens.map((token) => `${token.kind} ${token.text}`)).toEqual(tokens);
  });

  it.each(['"', "'", '/*', '/**/', 'r#', 'r#"', String.raw`'\u{`, 'b'])('reads a million times %j', (part) =>
  {
    const text = part.repeat(1_000_000);

    expect(listCodeTokens(text, '.rs').at(-1)?.end).toBe(text.length);
  });

  it.each(['/* a /* b */', '"a', 'r#"a"', 'ensures { a', 'ensures { {- }', `'`])('reads %j to its end', (text) =>
  {
    const tokens = listCodeTokens(text, '.rt');

    expect(tokens.at(-1)?.end).toBe(text.length);
    expect(tokens.map((token) => token.isClosed)).toEqual([...tokens.slice(1).map(() => true), false]);
  });

  it.each([
    { text: 'fn stop() -> ! canceled { a } { b }', logic: ['{ a }'] },
    { text: 'fn list() -> Vec<u8> total_if { a } { b }', logic: ['{ a }'] },
    { text: 'fn list() -> Vec<Vec<u8>> total_if { a } { b }', logic: ['{ a }'] },
    { text: "fn call<F>(f: F) where F: for<'a> Fn(&'a u8) -> Vec<u8> spec { a } { b }", logic: ['{ a }'] },
    { text: 'let f = |x| total_if { a } { b };', logic: ['{ a }'] },
    { text: 'let f = || canceled { a } { b };', logic: ['{ a }'] },
    { text: 'fn f() requires { a } canceled { b } always { c } { d }', logic: ['{ a }', '{ b }', '{ c }'] },
    { text: 'if items.any(|x| total_if { a } { b }) || canceled { c }', logic: ['{ a }'] },
    { text: 'match x { y if z => |x| total_if { a } { b }, _ => c }', logic: ['{ a }'] },
    { text: 'if a { b } let f = || canceled { c } { d };', logic: ['{ c }'] },
    { text: 'fn f<T>() where T: Copy, total_if { a } { b }', logic: ['{ a }'] },
    { text: "fn f<T>() where T: 'static spec { a } { b }", logic: ['{ a }'] },
    { text: 'fn f() -> impl Fn(u8) -> u8 always io { a } { b }', logic: ['{ a }'] },
    { text: 'fn f() -> A<u8, { b }> total_if { a } { c }', logic: ['{ a }'] },
    { text: 'fn f() -> A<<T as B>::C> total_if { a } { c }', logic: ['{ a }'] },
    { text: 'fn f() -> b!{ c } total_if { a } { d }', logic: ['{ a }'] },
    { text: 'fn f() -> spec spec { a } { b }', logic: ['{ a }'] },
    { text: 'trait T { fn f() spec { a }; fn g() total_if { b } { c } }', logic: ['{ a }', '{ b }'] },
    { text: 'let f = async |x| -> Vec<u8> total_if { a } { b };', logic: ['{ a }'] },
    { text: 'let f = |x| |y| requires { a } canceled { b } { c };', logic: ['{ a }', '{ b }'] },
  ])('takes the brace of a clause for logic in %j', ({ text, logic }) =>
  {
    const logicTokens = listCodeTokens(text, '.rt').filter((token) => token.kind === 'logic');

    expect(logicTokens.map((token) => token.text)).toEqual(logic);
  });

  it.each([
    'if !canceled { a }',
    'if done || canceled { a } else if !always { b }',
    'if (done || is_late(now)) || canceled { a }',
    'if items.any(|x| { x }) || canceled { a }',
    'while size > spec { a }',
    'for x in left | spec { a }',
    'match !canceled { _ => a }',
    'match x { y if !canceled => { a } }',
    'mod spec { a }',
    'macro_rules! spec { a }',
    'if a { b } canceled = unsafe { c };',
    'if let F { a } = b && !canceled { c }',
    'if unsafe { a } && !canceled { b }',
    'if unsafe { a } || canceled { b }',
    'if a as A<u8> || canceled { b }',
    'Foo { a, spec: Bar { b } }',
    'fn f() -> spec { a }',
    "fn f() -> &'static spec { a }",
    'fn f<T>() where T: Copy + spec { a }',
    'fn f<T, spec>() where T: Copy, spec: Copy { a }',
    'fn f() { spec { a } }',
    'type F = fn(u8) -> u8; mod spec { a }',
    'let f = |x| canceled = unsafe { a };',
    'let f = |x| canceled && match canceled { _ => a };',
    'let f = |x| match canceled { _ => a };',
    'match x { | A => b, | spec { a } => c }',
  ])('takes no brace for logic in %j', (text) =>
  {
    expect(listCodeTokens(text, '.rt').filter((token) => token.kind === 'logic')).toEqual([]);
  });

  it.each([
    'for name in requires { a }',
    'if ensures { a }',
    'let ghost = Ghost { a };',
    'fn f() -> spec where T: Copy, total_if { a }',
    'prove! { a }',
  ])('takes no brace of a .rs file for logic in %j', (text) =>
  {
    expect(listCodeTokens(text, '.rs').filter((token) => token.kind === 'logic')).toEqual([]);
  });

  it('reads a long run of clauses in a moment', () =>
  {
    const tokens = listCodeTokens(`fn f() ${'spec {} '.repeat(100_000)}`, '.rt');

    expect(tokens.filter((token) => token.kind === 'logic')).toHaveLength(100_000);
  });
});

describe('blankCommentsAndTexts', () =>
{
  it('uses the rules of the file when the same brace can start a clause or ordinary code', () =>
  {
    const source = 'fn f() ensures /* a */ { value -- name\n} { r#"text"# }';

    expect(blankCommentsAndTexts(source, '.rs')).toBe('fn f() ensures   { value -- name\n} {   }');
    expect(blankCommentsAndTexts(source, '.rt')).toBe('fn f() ensures   { value  \n} {   }');
  });

  it.each([
    ['a // name\nb', 'a  \nb'],
    ['a /* x /* name */ y\nname */ b', 'a  \n  b'],
    ['a("x\\"name", b\'n\', \'\\\'\', r"\\", name)', 'a( ,  ,  ,  , name)'],
    ['r#"name"# r##"name"#"## name', '    name'],
    ["'name: loop { break 'name; }", ' : loop { break  ; }'],
    ['r#name $name', 'r#name $name'],
    // In the logic of a clause the rules are those of AnTT.
    ['fn f() ensures { name -- name }\n} {}', 'fn f() ensures { name  \n} {}'],
    ['prove! { {- name {- name -} -} name }', 'prove! {   name }'],
    ['f(ghost n: { name } = { name -- name\n})', 'f(ghost n: { name } = { name  \n})'],
  ])('keeps the code of %j', (text, code) =>
  {
    expect(blankCommentsAndTexts(text, '.rt')).toBe(code);
  });

  it.each([
    ['-- name\nuse name', ' \nuse name'],
    ["a--name «--name» n' b'x' \"-- \\\" name", "a--name «--name» n'    "],
    // Two hyphens hide no end of a block, and a text ends with its line.
    ['{- name -- -} name "name\nname', '  name  \nname'],
    ['{- name {- -}\nname', ' \n '],
    ['name // name', 'name // name'],
  ])('keeps the logic of %j', (text, code) =>
  {
    expect(blankCommentsAndTexts(text, '.antt')).toBe(code);
  });

  it.each(['.rt', '.antt'] as const)('reads a literal of twenty million characters in a %s file', (extension) =>
  {
    expect(blankCommentsAndTexts(`"${'a'.repeat(20_000_000)}" name`, extension)).toBe('  name');
  });
});
