import { SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';
import { defaultReleaseAgeSettings, projectlessRoot } from '@rattlebell/resolver/version-refusals';
import { describe, expect, it } from 'vitest';

import type { ManifestCursor, ManifestReading, TextSpan } from './manifest-text.ts';

import { findManifestCursor, readManifestText } from './manifest-text.ts';

const listEntryTexts = (reading: ManifestReading): string[] =>
{
  return reading.entries.map((entry) =>
  {
    return `${entry.list} ${entry.name} ${entry.value.kind === 'range' ? entry.value.range : entry.value.kind}`;
  });
};

const cutSpan = (text: string, span: TextSpan): string =>
{
  return text.slice(span.start, span.end);
};

describe('readManifestText', () =>
{
  it('reads the entries of each list in the order of the file, with the spans of their tokens', () =>
  {
    const text = `{
  "overrides": { "text_utf8": "2.0.0" },
  "dependencies": { "acme__http": "^1.0.0", "strings": { "path": "../strings" } },
  "failedProofDependencies": { "parser": "1.0.0" },
  "unsafeDependencies": { "lexer": "~1.2.0" }
}`;
    const reading = readManifestText(text);

    expect(listEntryTexts(reading)).toEqual([
      'overrides text_utf8 2.0.0',
      'dependencies acme__http ^1.0.0',
      'dependencies strings path',
      'failedProofDependencies parser 1.0.0',
      'unsafeDependencies lexer ~1.2.0',
    ]);
    expect(reading.entries.map((entry) => [cutSpan(text, entry.keySpan), cutSpan(text, entry.valueSpan)])).toEqual([
      ['"text_utf8"', '"2.0.0"'],
      ['"acme__http"', '"^1.0.0"'],
      ['"strings"', '{ "path": "../strings" }'],
      ['"parser"', '"1.0.0"'],
      ['"lexer"', '"~1.2.0"'],
    ]);
    expect(reading.rules).toEqual({
      kind: 'readable',
      root: {
        ...defaultReleaseAgeSettings,
        dependencies: { acme__http: '^1.0.0', strings: { path: '../strings' } },
        unsafeDependencies: { lexer: '~1.2.0' },
        failedProofDependencies: { parser: '1.0.0' },
        overrides: { text_utf8: '2.0.0' },
      },
      pin: null,
    });
  });

  it.each([
    { title: 'an empty text', text: '' },
    { title: 'a list', text: '[]' },
    {
      title: 'lists that are no objects',
      text: '{ "dependencies": ["a"], "overrides": "a", "unsafeDependencies": 1 }',
    },
    { title: 'keys of Object.prototype', text: '{ "__proto__": { "dependencies": { "a": "1.0.0" } }, "toString": 1 }' },
    {
      title: 'names that do not read',
      text: '{ "dependencies": { "": "1.0.0", "A-b": "1.0.0", "__proto__": "1.0.0" } }',
    },
  ])('reads no entry from $title', ({ text }) =>
  {
    expect(readManifestText(text)).toEqual({
      entries: [],
      rules: { kind: 'readable', root: projectlessRoot, pin: null },
    });
  });

  it('reads a package named as a member of Object.prototype', () =>
  {
    const reading = readManifestText('{ "dependencies": { "constructor": "^1.0.0" } }');

    expect(listEntryTexts(reading)).toEqual(['dependencies constructor ^1.0.0']);
  });

  it('keeps a half-typed entry as unreadable and out of the rules, and reads every other one', () =>
  {
    const reading = readManifestText(`{
  "dependencies": { "a": "^", "b": , "c": { "path": 1 }, "d": "^1.0.0", "e" },
  "failedProofDependencies": { "f": "^1.0.0" }
}`);

    expect(listEntryTexts(reading)).toEqual([
      'dependencies a unreadable',
      'dependencies b unreadable',
      'dependencies c unreadable',
      'dependencies d ^1.0.0',
      'dependencies e unreadable',
      'failedProofDependencies f unreadable',
    ]);
    expect(reading.rules).toMatchObject({ root: { dependencies: { d: '^1.0.0' }, failedProofDependencies: {} } });
  });

  it('gives an entry without a value an empty span behind its colon', () =>
  {
    const text = '{ "dependencies": { "a": } }';

    expect(readManifestText(text).entries[0]?.valueSpan).toEqual({ start: 24, end: 24 });
  });

  it('reads a file that ends in the middle, and one with comments', () =>
  {
    expect(listEntryTexts(readManifestText('{ "dependencies": { "a": "1.0.0", "b": {'))).toEqual([
      'dependencies a 1.0.0',
      'dependencies b unreadable',
    ]);
    expect(listEntryTexts(readManifestText('{ // x\n "dependencies": { /* y */ "a": "1.0.0", } }'))).toEqual([
      'dependencies a 1.0.0',
    ]);
  });

  it('takes the last of a key that stands twice', () =>
  {
    const reading = readManifestText(`{
  "dependencies": { "a": "1.0.0" },
  "dependencies": { "b": "1.0.0", "c": "1.0.0", "b": "2.0.0" }
}`);

    expect(listEntryTexts(reading)).toEqual(['dependencies c 1.0.0', 'dependencies b 2.0.0']);
  });

  it('reads the pin and the release age settings', () =>
  {
    const reading = readManifestText(
      `{ "rattle": "${SPEC_PIN}", "minimumReleaseAgeHours": 0, "minimumReleaseAgeExclude": ["acme__*"] }`,
    );

    expect(reading.rules).toMatchObject({
      pin: SPEC_PIN,
      root: { minimumReleaseAgeHours: 0, minimumReleaseAgeExclude: ['acme__*'] },
    });
    expect(readManifestText('{ "rattle": null }').rules).toMatchObject({ kind: 'readable', pin: null });
  });

  it.each([
    { key: 'rattle', member: '"rattle": "rattle-foundation@0.1' },
    { key: 'rattle', member: '"rattle":' },
    { key: 'rattle', member: '"rattle"' },
    { key: 'minimumReleaseAgeHours', member: '"minimumReleaseAgeHours": -1' },
    { key: 'minimumReleaseAgeHours', member: '"minimumReleaseAgeHours":' },
    { key: 'minimumReleaseAgeExclude', member: '"minimumReleaseAgeExclude": ["acme_"]' },
    { key: 'minimumReleaseAgeExclude', member: '"minimumReleaseAgeExclude":' },
  ])('names the key $key that does not read in $member', ({ key, member }) =>
  {
    expect(readManifestText(`{ ${member}\n}`).rules).toEqual({ kind: 'unreadable', key: key });
  });
});

// The bar stands for the cursor.
const findCursorAtBar = (textWithBar: string): { text: string; cursor: ManifestCursor | null; } =>
{
  const text = textWithBar.replace('|', '');

  return { text: text, cursor: findManifestCursor(text, textWithBar.indexOf('|')) };
};

describe('findManifestCursor', () =>
{
  it.each([
    { text: '{ "dependencies": { "ac|me": "1.0.0" } }', typed: 'ac', span: '"acme"', hasValue: true },
    { text: '{ "dependencies": { "ac|" } }', typed: 'ac', span: '"ac"', hasValue: false },
    { text: '{ "dependencies": { "ac|" /* x */ : } }', typed: 'ac', span: '"ac"', hasValue: true },
    { text: '{ "dependencies": { "a": "1.0.0"\n "b|" } }', typed: 'b', span: '"b"', hasValue: false },
    { text: '{ "dependencies": { "ac|\n "b": "1.0.0" } }', typed: 'ac', span: '"ac', hasValue: false },
    { text: '{ "dependencies": { "ac| } }', typed: 'ac', span: '"ac', hasValue: false },
    { text: '{ "dependencies": { "ac|', typed: 'ac', span: '"ac', hasValue: false },
    { text: '{ "dependencies": {|} }', typed: '', span: '', hasValue: false },
    { text: '{ "dependencies": { "a": "1.0.0", | } }', typed: '', span: '', hasValue: false },
    { text: '{ "dependencies": {\n |\n "a": "1.0.0" } }', typed: '', span: '', hasValue: false },
  ])('finds a name in $text', ({ text: textWithBar, typed, span, hasValue }) =>
  {
    const { text, cursor } = findCursorAtBar(textWithBar);

    expect(cursor).toMatchObject({ kind: 'name', list: 'dependencies', typedText: typed, hasValue: hasValue });
    expect(cursor === null ? null : cutSpan(text, cursor.span)).toBe(span);
  });

  it.each([
    { text: '{ "overrides": { "a": "^1|.0.0" } }', typed: '^1', span: '"^1.0.0"' },
    { text: '{ "overrides": { "a": "|" } }', typed: '', span: '""' },
    { text: '{ "overrides": { "a": "^1|,\n "b": "1.0.0" } }', typed: '^1', span: '"^1' },
    { text: '{ "overrides": { "a": | } }', typed: '', span: '' },
    { text: '{ "overrides": { "a":|, "b": "1.0.0" } }', typed: '', span: '' },
    { text: '{ "overrides": { "a": |\n "b": "1.0.0" } }', typed: '', span: '' },
    { text: '{ "overrides": { "a": |', typed: '', span: '' },
  ])('finds a range in $text', ({ text: textWithBar, typed, span }) =>
  {
    const { text, cursor } = findCursorAtBar(textWithBar);

    expect(cursor).toMatchObject({ kind: 'range', list: 'overrides', name: 'a', typedText: typed });
    expect(cursor === null ? null : cutSpan(text, cursor.span)).toBe(span);
  });

  it.each([
    '|',
    '{ | }',
    '{ "depend|encies": {} }',
    '{ "dependencies": | }',
    '{ "scripts": { "a|": "b" } }',
    '{ "dependencies": { "a"|: "1.0.0" } }',
    '{ "dependencies": { "a": |"1.0.0" } }',
    '{ "dependencies": { "a": "1.0.0"| } }',
    '{ "dependencies": { "a": 1| } }',
    '{ "dependencies": { "a": {} | } }',
    '{ "dependencies": { "a": { | } } }',
    '{ "dependencies": { "a": { "path": "|" } } }',
    '{ "dependencies": { "A-b": "|" } }',
    '{ "dependencies": { "a" "b|" } }',
    '{ "dependencies": ["a|"] }',
    '{ "dependencies": ["a", | ] }',
    '{ "dependencies": { // a|\n } }',
    '{ "dependencies": { /* "a|" */ } }',
  ])('finds none in %s', (textWithBar) =>
  {
    expect(findCursorAtBar(textWithBar).cursor).toBeNull();
  });
});
