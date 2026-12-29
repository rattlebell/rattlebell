import { describe, expect, it } from 'vitest';

import { formatDocsMarkdown } from './markdown.ts';
import {
  buildHostilePage,
  buildSpecEntry,
  buildSpecPage,
  emptySpecPage,
  hostileTexts,
  narrowedSpecPage,
  specPage,
} from './page.fixtures.ts';

const formatNote = (note: string): string =>
{
  return formatDocsMarkdown(buildSpecPage({ title: 'shapes', notes: [note] })).slice('# shapes\n\n---\n\n'.length, -1);
};

const formatComment = (comment: string): string =>
{
  const page = buildSpecPage({ title: 'shapes', entries: [buildSpecEntry({ comment: comment })] });

  return formatDocsMarkdown(page).split('\n').filter((line) => line.startsWith('>')).join('\n');
};

describe('formatDocsMarkdown', () =>
{
  it('gives each entry one heading, its contract right below its signature, and its comment as a quote', () =>
  {
    expect(formatDocsMarkdown(specPage)).toBe(`# \`@acme/shapes\` 1.2.0

This comes from the registry, read from the sources with Rattle Foundation 0.1.0-preview.3.

## module \`acme__shapes\`

### function \`acme__shapes::half\`

\`\`\`rust
pub fn half(shape: &Square, at: *mut u8) -> Square
\`\`\`

\`\`\`
requires { shape.label ≤ 100 }
\`\`\`

\`\`\`
requires* { at ↦ 1 }
ensures* { at ↦ 2 }
\`\`\`

This is about the raw memory the function takes and gives back.

- its source says it always ends
- Rattle proved that it never panics.
- Rattle refuted that it does no IO, such as for at = 0

> Cuts a *square* in \`half\`.
>
> **Errors**
>
> 1. It has no side (\`https://example.com/sides\`).
> 2. It is **thin**:
>
>    - very
>
> \`\`\`
> half(square, at)
> \`\`\`

### type \`acme__shapes::Square\`

\`\`\`rust
pub struct Square {
    pub label: Side,
    // private fields
}
\`\`\`

> Four equal sides.

#### function \`<acme__shapes::Square as acme__shapes::Shape>::width\`

\`impl Shape for Square\`

\`\`\`rust
fn width(&self) -> Side
\`\`\`

\`\`\`
where T: core::cmp::Ord
ensures positive { result ≥ 1 }
\`\`\`

### trait \`acme__shapes::Shape\`

---

A claim without a finding is open: Rattle proved neither the claim nor its opposite.
`);
  });

  it('says of a narrowed page what the document lacks', () =>
  {
    expect(formatDocsMarkdown(narrowedSpecPage)).toContain(`
### type \`acme__shapes::Square\`

- the document, narrowed to the path, lists no declaration of it

#### function `);
  });

  it('says of a page without an entry what it says', () =>
  {
    expect(formatDocsMarkdown(emptySpecPage)).toBe(`# \`@acme/shapes\` 1.2.0

This comes from the registry, read from the sources with Rattle Foundation 0.1.0-preview.3.

The package offers no function to another package, as a program does.

---

A claim without a finding is open: Rattle proved neither the claim nor its opposite.
`);
  });
});

describe('a text outside code', () =>
{
  it.each<{ text: string; markdown: string; }>([
    { text: 'row_width of a__b, not _c_ or d_', markdown: 'row_width of a__b, not \\_c\\_ or d\\_' },
    { text: '*a* **b** ~~c~~ `d` $e$ f\\', markdown: '\\*a\\* \\*\\*b\\*\\* \\~\\~c\\~\\~ \\`d\\` \\$e\\$ f\\\\' },
    { text: '<img src=x onerror=alert(1)> &lt;', markdown: '\\<img src=x onerror=alert(1)> \\&lt;' },
    { text: '[a](javascript:alert) ![b](c)', markdown: '\\[a](javascript:alert) !\\[b](c)' },
    { text: '# a', markdown: '\\# a' },
    { text: '- a', markdown: '\\- a' },
    { text: '+ a', markdown: '\\+ a' },
    { text: '1. a', markdown: '1\\. a' },
    { text: '2) a', markdown: '2\\) a' },
    { text: '> a', markdown: '\\> a' },
    { text: '| a | b |', markdown: '\\| a \\| b \\|' },
    { text: '--- a', markdown: '\\--- a' },
    { text: '=== a', markdown: '\\=== a' },
    { text: '```', markdown: '\\`\\`\\`' },
    { text: '    a\n\n\tb  \nc', markdown: 'a b c' },
    { text: 'x ≤ 1.5 - 2, a -> b', markdown: 'x ≤ 1.5 - 2, a -> b' },
  ])('forms no markup of $text', ({ text, markdown }) =>
  {
    expect(formatNote(text)).toBe(markdown);
  });

  it.each<{ text: string; markdown: string; }>([
    { text: '@somebody, (@acme/team)', markdown: '`@somebody`, (`@acme/team`)' },
    { text: 'me@evil.example', markdown: '`me@evil.example`' },
    { text: '#12 acme/app#12 GH-12', markdown: '`#12` `acme/app#12` `GH-12`' },
    { text: 'https://a.example WWW.a.example', markdown: '`https://a.example` `WWW.a.example`' },
    { text: 'at 0123abc', markdown: 'at `0123abc`' },
    { text: ':smile: a::b::c', markdown: '`:smile:` `a::b::c`' },
    { text: '@a`b', markdown: '``@a`b``' },
    { text: '`@a`', markdown: '`` `@a` ``' },
  ])('stands as code where GitHub would link it: $text', ({ text, markdown }) =>
  {
    expect(formatNote(text)).toBe(markdown);
  });
});

describe('a comment', () =>
{
  it.each<{ title: string; comment: string; markdown: string; }>([
    {
      title: 'its line breaks, whose lines form no markup',
      comment: 'One\n| a |\n=== \n1950. two',
      markdown: '> One\n> \\| a \\|\n> \\===\n> 1950\\. two',
    },
    { title: 'a heading as strong text', comment: '# The **big** one', markdown: '> **The big one**' },
    {
      title: 'two lists in a row as two',
      comment: '- a\n* b',
      markdown: '> - a\n>\n> <!-- -->\n>\n> - b',
    },
    {
      title: 'code with a longer fence than any in it',
      comment: '~~~\n```\n# a\n~~~',
      markdown: '> ````\n> ```\n> # a\n> ````',
    },
    {
      title: 'code in an item, as deep as the item',
      comment: '10. a\n\n    ```\n    <b>\n    ```',
      markdown: '> 10. a\n>\n>     ```\n>     <b>\n>     ```',
    },
    {
      title: 'numbers up to the last one an item can have',
      comment: '999999999. a\n1. b',
      markdown: '> 999999999. a\n> 999999999. b',
    },
    { title: 'neighbors of code as one code', comment: '@a`b`', markdown: '> `@ab`' },
    { title: 'nothing of blanks', comment: ' \n ', markdown: '' },
  ])('keeps $title', ({ comment, markdown }) =>
  {
    expect(formatComment(comment)).toBe(markdown);
  });
});

describe('a page of hostile texts', () =>
{
  it.each(hostileTexts)('has the headings of bell alone, and closes each fence it opens: %j', (text) =>
  {
    const headings: string[] = [];
    let openFence: string | null = null;

    for (const line of formatDocsMarkdown(buildHostilePage(text)).split('\n'))
    {
      const fence = /^(?:> )?(`{3,})(?:rust)?$/u.exec(line)?.[1] ?? null;

      if (openFence === null)
      {
        openFence = fence;
      }
      else if (fence === openFence)
      {
        openFence = null;
      }

      if (openFence === null && /^(?:> )?\s*#/u.test(line))
      {
        headings.push(line.slice(0, line.indexOf(' ')));
      }
    }

    expect(headings).toEqual(['#', '##', '###', '###']);
    expect(openFence).toBeNull();
  });
});
