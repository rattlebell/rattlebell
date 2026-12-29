import { describe, expect, it } from 'vitest';

import type { DocsPage } from '../../resolve/docs/page.ts';

import { drawSpecPerson, drawSpecPlain } from '../../testing/drawn-output.ts';
import { listDocsBlocks } from './blocks.ts';
import { buildHostilePage, emptySpecPage, hostileTexts, narrowedSpecPage, specPage } from './page.fixtures.ts';

const drawPlain = (page: DocsPage): string =>
{
  return drawSpecPlain(() => listDocsBlocks(page));
};

describe('listDocsBlocks', () =>
{
  it('shows a person each name with its signature, its contract, and its comment as it was written', () =>
  {
    expect(drawSpecPerson(() => listDocsBlocks(specPage))).toBe(`
  @acme/shapes 1.2.0

  This comes from the registry, read from the sources with Rattle Foundation 0.1.0-preview.3.

  module acme__shapes

  function acme__shapes::half
    Signature
      pub fn half(shape: &Square, at: *mut u8) -> Square

    Contract
      requires { shape.label ≤ 100 }

      requires* { at ↦ 1 }
      ensures* { at ↦ 2 }

      This is about the raw memory the function takes and gives back.

      its source says it always ends

      Rattle proved that it never panics.
      Rattle refuted that it does no IO, such as for at = 0

    Comment
      Cuts a *square* in \`half\`.

      # Errors

      1. It has [no side](https://example.com/sides).
      2. It is **thin**:
         - very

      \`\`\`rt
      half(square, at)
      \`\`\`

  type acme__shapes::Square
    Declaration
      pub struct Square {
          pub label: Side,
          // private fields
      }

    Comment
      Four equal sides.

  function <acme__shapes::Square as acme__shapes::Shape>::width
    impl Shape for Square

    Signature
      fn width(&self) -> Side

    Contract
      where T: core::cmp::Ord
      ensures positive { result ≥ 1 }

  trait acme__shapes::Shape

  A claim without a finding is open: Rattle proved neither the claim nor its opposite.
`);
  });

  it('shows a narrowed page in the plain form', () =>
  {
    expect(drawPlain(narrowedSpecPage)).toBe(`@acme/shapes 1.2.0
This comes from the registry, read from the sources with Rattle Foundation 0.1.0-preview.3.
It shows only what the path "Square::width" names, with everything below it.

module acme__shapes:

type acme__shapes::Square:
  Contract:
    the document, narrowed to the path, lists no declaration of it

function <acme__shapes::Square as acme__shapes::Shape>::width:
  impl Shape for Square

  Signature:
    fn width(&self) -> Side

  Contract:
    where T: core::cmp::Ord
    ensures positive { result ≥ 1 }

A claim without a finding is open: Rattle proved neither the claim nor its opposite.
`);
  });

  it('shows what a page without an entry says', () =>
  {
    expect(drawPlain(emptySpecPage)).toBe(`@acme/shapes 1.2.0
This comes from the registry, read from the sources with Rattle Foundation 0.1.0-preview.3.
The package offers no function to another package, as a program does.
A claim without a finding is open: Rattle proved neither the claim nor its opposite.
`);
  });

  it.each(hostileTexts)('lets no line of a stranger start where a title of bell does: %j', (text) =>
  {
    const page = { ...buildHostilePage(text), title: 'Title', lead: [], notes: [] };
    const titles = drawPlain(page).split('\n').filter((line) => /^( {2})?\S/u.test(line));

    // The title of the page, and of each entry its own, its impl, and those of its three parts.
    expect(titles).toHaveLength(1 + page.entries.length * 5);
  });
});
