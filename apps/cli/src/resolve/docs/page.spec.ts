import type { ContractsDocument } from '@rattlebell/contract/contracts-document';

import type { DocsEntry, DocsPageSource } from './page.ts';

import { describe, expect, it } from 'vitest';

import { contractsDocumentSchema } from '@rattlebell/contract/contracts-document';
import { scoredDimensions } from '@rattlebell/contract/package-scores';
import { recordedDocuments } from '@rattlebell/proof-system/recorded-documents.fixtures';

import { narrowDocument } from './narrow-document.ts';
import { buildDocsPage } from './page.ts';

const { shapes, base64, checksum, exampleApp } = recordedDocuments;

type FunctionFields = Record<string, unknown>;

const [plainFunction] = shapes.functions.filter((entry) => entry.name === 'paint');

// The document of the shapes with these functions alone and without a type.
const buildDocument = (functions: FunctionFields[], fields: Partial<ContractsDocument> = {}): ContractsDocument =>
{
  return contractsDocumentSchema.parse({
    ...shapes,
    types: [],
    functions: functions.map((entry) =>
    {
      return { ...plainFunction, compilerPath: entry['path'], ...entry };
    }),
    ...fields,
  });
};

// A function of an impl for a type of another package.
const buildImpl = (trait: string): FunctionFields =>
{
  return { path: `<u32 as ${trait}>::f`, name: 'f', owner: { kind: 'impl', type: 'u32', trait: trait } };
};

const listEntries = (document: ContractsDocument, source: Partial<DocsPageSource> = {}): DocsEntry[] =>
{
  return buildDocsPage({ origin: 'registry', document: document, path: null, ...source }).entries;
};

const listOutline = (entries: DocsEntry[]): string[] =>
{
  return entries.map((entry) => `${'  '.repeat(entry.depth - 1)}${entry.kind} ${entry.path}`);
};

const findEntry = (entries: DocsEntry[], kind: DocsEntry['kind'], path: string): DocsEntry | undefined =>
{
  return entries.find((entry) => entry.kind === kind && entry.path === path);
};

const buildEntryOf = (fields: FunctionFields): DocsEntry | undefined =>
{
  return listEntries(buildDocument([{ path: 'acme__shapes::f', ...fields }]))[1];
};

const narrowOrThrow = (document: ContractsDocument, path: string): ContractsDocument =>
{
  const narrowed = narrowDocument(document, path);

  if (!narrowed.success)
  {
    throw new Error(`${path} names nothing.`);
  }

  return narrowed.value;
};

const UNLISTED_KINDS_NOTE =
  'The document lists no constant, static, type alias, trait, or macro, because the compiler does not report them.';

describe('the frame of a page', () =>
{
  it('says of a served document where it comes from and what an open claim is', () =>
  {
    const page = buildDocsPage({ origin: 'registry', document: shapes, path: null });

    expect({ title: page.title, lead: page.lead, notes: page.notes }).toEqual({
      title: '@acme/shapes 1.2.0',
      lead: ['This comes from the registry, read from the sources with Rattle Foundation 0.1.0-preview.3.'],
      notes: [
        'A claim without a finding is open: Rattle proved neither the claim nor its opposite.',
        UNLISTED_KINDS_NOTE,
      ],
    });
  });

  it('says of a built and narrowed document what narrowed it, and that nobody was asked', () =>
  {
    const page = buildDocsPage({ origin: 'built', document: narrowOrThrow(shapes, 'Ten'), path: 'Ten' });

    expect({ lead: page.lead, notes: page.notes }).toEqual({
      lead: [
        'This was built on this machine from the sources with Rattle Foundation 0.1.0-preview.3.',
        'It shows only what the path "Ten" names, with everything below it.',
        'No function stands below this path.',
      ],
      notes: [
        'Nobody was asked what Rattle proved, so no finding means "not asked" and not "not proved".',
        UNLISTED_KINDS_NOTE,
      ],
    });
  });

  it('says of a program that it offers no function, with the notes of every page', () =>
  {
    const page = buildDocsPage({ origin: 'registry', document: exampleApp, path: null });

    expect(page.lead[1]).toBe('The package offers no function to another package, as a program does.');
    expect(page.entries).toEqual([]);
    expect(page.notes).toHaveLength(2);
  });
});

describe('the reading order', () =>
{
  it('puts the functions of the root first, then its types and its traits with their functions', () =>
  {
    expect(listOutline(listEntries(shapes))).toEqual([
      'module acme__shapes',
      '  function acme__shapes::half',
      '  function acme__shapes::paint',
      '  function acme__shapes::at_most_ten',
      '  function acme__shapes::print_length',
      '  function acme__shapes::printf',
      '  type acme__shapes::Paint',
      '  type acme__shapes::Square',
      '    function <acme__shapes::Square as acme__shapes::Shape>::width',
      '  type acme__shapes::Grid',
      '    function acme__shapes::Grid<T, WIDTH>::row_width',
      '  type acme__shapes::Ten',
      '  trait acme__shapes::Shape',
      '    function acme__shapes::Shape::width',
    ]);
  });

  it('puts the functions of an impl below their type, whichever module the impl stands in', () =>
  {
    expect(listOutline(listEntries(base64)).slice(0, 10)).toEqual([
      'module rattlebell__base64::alphabet',
      '  type rattlebell__base64::alphabet::Alphabet',
      '    function <rattlebell__base64::alphabet::Alphabet as std::fmt::Debug>::fmt',
      'module rattlebell__base64::config',
      '  function rattlebell__base64::config::encode',
      '  function rattlebell__base64::config::decode',
      '  type rattlebell__base64::config::Config',
      '    function <rattlebell__base64::config::Config as std::fmt::Debug>::fmt',
      '    function rattlebell__base64::config::Config::decode',
      '    function rattlebell__base64::config::Config::encode',
    ]);
  });

  it('orders the modules by path behind the root, a parent right before its children', () =>
  {
    const paths = ['b::f', 'a_b::f', 'a::b::f', 'a::f', 'f'].map((path) => ({ path: `acme__shapes::${path}` }));
    const modules = listEntries(buildDocument(paths)).filter((entry) => entry.kind === 'module');

    expect(modules.map((entry) => entry.path)).toEqual([
      'acme__shapes',
      'acme__shapes::a',
      'acme__shapes::a::b',
      'acme__shapes::a_b',
      'acme__shapes::b',
    ]);
  });

  it('puts an impl for a type of another package to its trait, or else to the root', () =>
  {
    const entries = listEntries(buildDocument([
      buildImpl('acme__shapes::sides::Sides'),
      buildImpl('acme__shapes::area::Area<u8>'),
      buildImpl('core::fmt::Debug'),
    ]));

    expect(listOutline(entries)).toEqual([
      'module acme__shapes',
      '  type u32',
      '    function <u32 as core::fmt::Debug>::f',
      'module acme__shapes::area',
      '  type u32',
      '    function <u32 as acme__shapes::area::Area<u8>>::f',
      'module acme__shapes::sides',
      '  type u32',
      '    function <u32 as acme__shapes::sides::Sides>::f',
    ]);
  });

  it('gives no two entries of a kind one key, also where a module and a function share a path', () =>
  {
    const document = buildDocument([
      { path: 'acme__shapes::codec' },
      { path: 'acme__shapes::codec::encode' },
      buildImpl('acme__shapes::a::A'),
      buildImpl('acme__shapes::b::B'),
    ]);

    for (const read of [document, shapes, base64, checksum])
    {
      const keys = listEntries(read).map((entry) => `${entry.kind} ${entry.key}`);

      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});

describe('an entry', () =>
{
  it('of a method says its impl, its contract, and the bounds its signature lacks', () =>
  {
    const entries = listEntries(shapes);

    expect(findEntry(entries, 'function', 'acme__shapes::Grid<T, WIDTH>::row_width')).toEqual({
      kind: 'function',
      depth: 3,
      key: 'acme__shapes::impl-Grid-T-WIDTH::row_width',
      path: 'acme__shapes::Grid<T, WIDTH>::row_width',
      implOf: 'impl Grid<T, WIDTH>',
      code: {
        text: 'pub fn row_width(&self) -> usize',
        uses: [{ written: null, resolved: '&acme__shapes::Grid<T, WIDTH>' }, { written: 'usize', resolved: 'usize' }],
      },
      bounds: ['T: core::cmp::PartialEq'],
      clauses: [{ text: 'ensures { result ≡ WIDTH }', note: null }],
      marks: [],
      findings: [],
      comment: 'How many cells a row has.\n\n    indented, as code',
    });
    expect(findEntry(entries, 'function', '<acme__shapes::Square as acme__shapes::Shape>::width')?.implOf)
      .toBe('impl Shape for Square');
    expect(findEntry(entries, 'function', 'acme__shapes::Shape::width')?.implOf).toBeNull();
  });

  it('of a function of a module shows no bounds, since its signature has them', () =>
  {
    expect(buildEntryOf({ bounds: ['T: core::cmp::Ord'] })).toMatchObject({ depth: 2, bounds: [] });
  });

  it('of a type shows its declaration with the types it names', () =>
  {
    expect(findEntry(listEntries(shapes), 'type', 'acme__shapes::Square')).toMatchObject({
      key: 'acme__shapes::Square',
      code: {
        text: 'pub struct Square {\n    pub label: Side,\n    // private fields\n}',
        uses: [{ written: 'Side', resolved: 'u32' }],
      },
      marks: [],
      comment: 'Above the first attribute.\nBetween the attributes.\nAfter the last attribute.',
    });
  });

  it('of a type without a declaration says that the document lists none, and a trait says nothing', () =>
  {
    const withoutTypes = { ...shapes, types: [] };
    const narrowed = listEntries(narrowOrThrow(shapes, 'Square::width'), { path: 'Square::width' });

    expect(findEntry(listEntries(withoutTypes), 'type', 'acme__shapes::Square')).toMatchObject({
      code: null,
      marks: ['the document lists no declaration of it'],
    });
    expect(findEntry(narrowed, 'type', 'acme__shapes::Square')?.marks)
      .toEqual(['the document, narrowed to the path, lists no declaration of it']);
    expect(findEntry(listEntries(shapes), 'trait', 'acme__shapes::Shape')).toMatchObject({ code: null, marks: [] });
  });

  it.each([
    {
      path: 'acme__shapes::half',
      marks: ['its source says it always ends', 'its source says it never panics'],
    },
    { path: 'acme__shapes::print_length', marks: ['it may do any IO, and no clause says which'] },
    {
      path: 'acme__shapes::printf',
      marks: ['its contract is taken on trust, since its body is of another language'],
    },
    { path: 'acme__shapes::paint', marks: [] },
  ])('of $path says what its source states', (testCase) =>
  {
    expect(findEntry(listEntries(shapes), 'function', testCase.path)?.marks).toEqual(testCase.marks);
  });

  it('says that a contract is not whole, and what a clause on raw memory is about', () =>
  {
    const clause = { keyword: 'requires', name: null, text: 'p ↦ 1', isAboutRawMemory: true, place: null };

    expect(buildEntryOf({ clauses: [clause], isComplete: false })).toMatchObject({
      clauses: [{
        text: 'requires* { p ↦ 1 }',
        note:
          'This is about the raw memory the function takes and gives back, so it states no fact about the arguments.',
      }],
      marks: ['its contract is not whole, since a clause it inherits could not be read'],
    });
  });

  it('says each finding in words, with the values of a counterexample', () =>
  {
    const findings = [
      { claim: 'never-panics', state: 'proved' },
      {
        claim: 'every-input',
        state: 'refuted',
        counterexample: { values: [{ name: 'length', value: '101' }, { name: 'side', value: '0' }] },
      },
      { claim: 'no-io', state: 'refuted', counterexample: null },
      { claim: 'terminates', state: 'refuted', counterexample: { values: [] } },
    ];

    expect(buildEntryOf({ findings: findings })?.findings).toEqual([
      { state: 'proved', text: 'Rattle proved that it never panics.' },
      {
        state: 'refuted',
        text: 'Rattle refuted that it takes every input its types allow, such as for length = 101, side = 0',
      },
      { state: 'refuted', text: 'Rattle refuted that it does no IO.' },
      { state: 'refuted', text: 'Rattle refuted that it always ends.' },
    ]);
  });

  it('has words of its own for each claim', () =>
  {
    const findings = scoredDimensions.map((claim) => ({ claim: claim, state: 'proved' }));
    const texts = buildEntryOf({ findings: findings })?.findings.map((finding) => finding.text);

    expect(new Set(texts).size).toBe(scoredDimensions.length);
  });
});

it('builds a page of names that are no paths, and of a clause of many lines', () =>
{
  const hostileTexts = ['', '::', '<', '>>::', 'a::', '\u{1F600}', '<<<'.repeat(100_000)];
  const document = buildDocument(
    hostileTexts.flatMap((text) => [
      { path: text, name: text, signature: text },
      { path: text, name: text, owner: { kind: 'impl', type: text, trait: text } },
      { path: text, name: text, owner: { kind: 'trait', trait: text } },
    ]),
  );
  const longClause = { keyword: '', name: '', text: ' a\n'.repeat(300_000), isAboutRawMemory: false, place: null };

  expect(listEntries(document).filter((entry) => entry.kind === 'function')).toHaveLength(hostileTexts.length * 3);
  expect(buildEntryOf({ clauses: [longClause] })?.clauses).toHaveLength(1);
});
