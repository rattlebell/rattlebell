import type { TypeUse } from '@rattlebell/contract/contracts-document';

import { typeUseSchema } from '@rattlebell/contract/contracts-document';

import type { DocsEntry, DocsPage } from '../../resolve/docs/page.ts';

const buildUse = (written: string | null, resolved: string): TypeUse =>
{
  return typeUseSchema.parse({ written: written, resolved: resolved });
};

export const buildSpecEntry = (fields: Partial<DocsEntry> = {}): DocsEntry =>
{
  return {
    kind: 'function',
    depth: 2,
    key: 'acme__shapes::half',
    path: 'acme__shapes::half',
    implOf: null,
    code: null,
    bounds: [],
    clauses: [],
    marks: [],
    findings: [],
    comment: null,
    ...fields,
  };
};

export const buildSpecPage = (fields: Partial<DocsPage> = {}): DocsPage =>
{
  return { title: '@acme/shapes 1.2.0', lead: [], entries: [], notes: [], ...fields };
};

const LEAD = 'This comes from the registry, read from the sources with Rattle Foundation 0.1.0-preview.3.';
const NOTE = 'A claim without a finding is open: Rattle proved neither the claim nor its opposite.';
const RAW_MEMORY_NOTE = 'This is about the raw memory the function takes and gives back.';

const rootEntry = buildSpecEntry({ kind: 'module', depth: 1, key: 'acme__shapes', path: 'acme__shapes' });

const squareEntry = buildSpecEntry({
  kind: 'type',
  key: 'acme__shapes::Square',
  path: 'acme__shapes::Square',
  code: {
    text: `pub struct Square {
    pub label: Side,
    // private fields
}`,
    uses: [buildUse('Side', 'u32')],
  },
  comment: 'Four equal sides.',
});

const widthEntry = buildSpecEntry({
  depth: 3,
  key: 'acme__shapes::impl-Shape-for-Square::width',
  path: '<acme__shapes::Square as acme__shapes::Shape>::width',
  implOf: 'impl Shape for Square',
  code: { text: 'fn width(&self) -> Side', uses: [buildUse(null, '&acme__shapes::Square'), buildUse('Side', 'u32')] },
  bounds: ['T: core::cmp::Ord'],
  clauses: [{ text: 'ensures positive { result ≥ 1 }', note: null }],
});

// Every kind of an entry, and every field of one.
export const specPage: DocsPage = buildSpecPage({
  lead: [LEAD],
  entries: [
    rootEntry,
    buildSpecEntry({
      code: {
        text: 'pub fn half(shape: &Square, at: *mut u8) -> Square',
        uses: [
          buildUse('&Square', '&acme__shapes::Square'),
          buildUse('*mut u8', '*mut u8'),
          buildUse('Square', 'acme__shapes::Square'),
        ],
      },
      clauses: [
        { text: 'requires { shape.label ≤ 100 }', note: null },
        { text: 'requires* { at ↦ 1 }', note: RAW_MEMORY_NOTE },
        { text: 'ensures* { at ↦ 2 }', note: RAW_MEMORY_NOTE },
      ],
      marks: ['its source says it always ends'],
      findings: [
        { state: 'proved', text: 'Rattle proved that it never panics.' },
        { state: 'refuted', text: 'Rattle refuted that it does no IO, such as for at = 0' },
      ],
      comment: `Cuts a *square* in \`half\`.

# Errors

1. It has [no side](https://example.com/sides).
2. It is **thin**:
   - very

\`\`\`rt
half(square, at)
\`\`\``,
    }),
    squareEntry,
    widthEntry,
    buildSpecEntry({ kind: 'trait', key: 'acme__shapes::Shape', path: 'acme__shapes::Shape' }),
  ],
  notes: [NOTE],
});

export const narrowedSpecPage: DocsPage = buildSpecPage({
  lead: [LEAD, 'It shows only what the path "Square::width" names, with everything below it.'],
  entries: [
    rootEntry,
    {
      ...squareEntry,
      code: null,
      comment: null,
      marks: ['the document, narrowed to the path, lists no declaration of it'],
    },
    widthEntry,
  ],
  notes: [NOTE],
});

export const emptySpecPage: DocsPage = buildSpecPage({
  lead: [LEAD, 'The package offers no function to another package, as a program does.'],
  notes: [NOTE],
});

// What a stranger could write to leave the place bell gave the text.
export const hostileTexts = [
  '</script><script>alert(1)</script>',
  '</style></code></pre><img src=x onerror=alert(1)>',
  "\"><b onclick='alert(1)'>&lt;",
  '` `` ``` ```` a `b`',
  '```\n# out\n~~~\n<b>',
  '[a](javascript:alert(1)) ![b](https://evil.example/a.png) [c]: https://evil.example',
  '@somebody and @acme/team, me@evil.example, #12, acme/app#12, GH-12',
  'https://evil.example www.evil.example ftp://evil.example 0123abcdef',
  '# a\n- b\n+ c\n1. d\n2) e\n> f\n| g | h |\n| - | - |\n===\n---\n:-:',
  '    indented\n\n\n\tcode  \nhard\\\nbreak',
  '*a* **b** _c_ __d__ ~~e~~ $f$ :smile: a::b::c',
];

// The text in every field a stranger has a part in.
export const buildHostilePage = (text: string): DocsPage =>
{
  const fields: Partial<DocsEntry> = {
    key: text,
    path: text,
    implOf: text,
    code: { text: text, uses: [buildUse(text, text), buildUse(null, text)] },
    bounds: [text],
    clauses: [{ text: text, note: text }],
    marks: [text],
    findings: [{ state: 'proved', text: text }],
    comment: text,
  };

  return {
    title: text,
    lead: [text],
    entries: [
      buildSpecEntry({ ...fields, kind: 'module', depth: 1 }),
      buildSpecEntry(fields),
      buildSpecEntry({ ...fields, kind: 'type' }),
    ],
    notes: [text],
  };
};
