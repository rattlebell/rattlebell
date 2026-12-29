import { describe, expect, it } from 'vitest';

import { computeIntegrity } from '@rattlebell/archive/integrity';

import type { DocsEntry, DocsPage } from '../../resolve/docs/page.ts';

import { DOCS_SCRIPT, DOCS_STYLE } from './html-assets.ts';
import { formatDocsHtml } from './html.ts';
import {
  buildHostilePage,
  buildSpecEntry,
  buildSpecPage,
  emptySpecPage,
  hostileTexts,
  narrowedSpecPage,
  specPage,
} from './page.fixtures.ts';

const listMatches = (html: string, expression: RegExp): string[] =>
{
  return [...html.matchAll(expression)].map((match) => match[1] ?? match[0]);
};

// Without the texts of html-assets.ts, whose rules and code hold characters of markup.
const removeAssets = (html: string): string =>
{
  return html.replace(DOCS_STYLE, '').replace(DOCS_SCRIPT, '');
};

// Each tag with its attributes, but for the anchors, which hold the key of an entry.
const listTags = (page: DocsPage): string[] =>
{
  return listMatches(removeAssets(formatDocsHtml(page)), /<[^>]*>/gu)
    .filter((tag) => tag !== '<wbr>')
    .map((tag) => tag.replace(/"(#?(?:module|type|trait|function))-[\w.-]*"/u, '"$1"'));
};

const formatEntry = (fields: Partial<DocsEntry>): string =>
{
  const html = formatDocsHtml(buildSpecPage({ entries: [buildSpecEntry(fields)] }));

  return listMatches(html, /<section[^>]*>\n([^]*?)\n<\/section>/gu).join('\n');
};

describe('the frame of the file', () =>
{
  it.each([
    { title: 'a page with everything', page: specPage },
    { title: 'an empty page', page: emptySpecPage },
    { title: 'a hostile page', page: buildHostilePage('</style></script><script>alert(1)</script>') },
  ])('of $title allows its own style and script alone', ({ page }) =>
  {
    const html = formatDocsHtml(page);
    const toSource = (text: string): string =>
    {
      return `'${computeIntegrity(new TextEncoder().encode(text))}'`;
    };
    const styles = listMatches(html, /<style>([^]*?)<\/style>/gu);
    const scripts = listMatches(html, /<script>([^]*?)<\/script>/gu);

    expect(styles).toEqual([DOCS_STYLE]);
    expect(scripts).toEqual([DOCS_SCRIPT]);
    expect(listMatches(html, /http-equiv="Content-Security-Policy" content="([^"]*)"/gu)).toEqual([
      [
        `default-src 'none'`,
        `script-src ${toSource(scripts.join(''))}`,
        `style-src ${toSource(styles.join(''))}`,
        `base-uri 'none'`,
        `form-action 'none'`,
      ].join('; '),
    ]);
  });

  it('loads nothing, and leads nowhere but to its own entries', () =>
  {
    const html = removeAssets(formatDocsHtml(specPage));
    const ids = listMatches(html, / id="([^"]*)"/gu);
    const fragments = listMatches(html, / href="([^"]*)"/gu);

    expect(html).not.toMatch(/ (?:src|srcset|style|on\w+)=|<link|<img|<iframe/u);
    expect(DOCS_STYLE).not.toMatch(/url\(|@import/u);
    expect(new Set(ids).size).toBe(ids.length);
    expect(fragments.filter((fragment) => !ids.includes(fragment.slice(1)) || !fragment.startsWith('#'))).toEqual([]);
  });

  it('has a language, a title, one first heading, and a labelled search that says its matches', () =>
  {
    const html = formatDocsHtml(specPage);

    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<title>@acme/shapes 1.2.0</title>');
    expect(listMatches(html, /<h\d/gu)).toEqual(['<h1', '<h2', '<h3', '<h3', '<h4', '<h3']);
    expect(html).toContain('<label for="search-field">');
    expect(html).toContain('<p id="search-matches" role="status" aria-live="polite"></p>');
  });

  it('shows everything without the script but the search', () =>
  {
    expect(listMatches(removeAssets(formatDocsHtml(specPage)), /<[^>]* hidden>/gu)).toEqual([
      '<div class="search" id="search" role="search" hidden>',
    ]);
  });

  it('has no index where the page has no entry', () =>
  {
    const html = removeAssets(formatDocsHtml(emptySpecPage));

    expect(html).not.toContain('<nav');
    expect(html).toContain('<p class="lead">The package offers no function to another package, as a program does.</p>');
  });
});

describe('the index', () =>
{
  it('names each entry without the path of the module above it', () =>
  {
    const names = listMatches(formatDocsHtml(narrowedSpecPage), /<li data-depth="\d"><a [^>]*>(.*?)<\/a>/gu);

    expect(names).toEqual([
      'acme__shapes',
      'Square',
      '&lt;acme__shapes::<wbr>Square as acme__shapes::<wbr>Shape&gt;::<wbr>width',
    ]);
  });
});

describe('an entry', () =>
{
  it('has its contract open right below its signature, whose types lead to their entries', () =>
  {
    expect(formatDocsHtml(specPage)).toContain(`<section class="entry" id="function-acme__shapes.3a..3a.half">
<h3><span class="kind">function</span> <a href="#function-acme__shapes.3a..3a.half"><code class="path">acme__shapes::<wbr>half</code></a></h3>
<pre><code>pub fn half(shape: &amp;<a href="#type-acme__shapes.3a..3a.Square">Square</a>, at: *mut u8) -&gt; <a href="#type-acme__shapes.3a..3a.Square">Square</a></code></pre>
<pre><code>requires { shape.label ≤ 100 }</code></pre>
<pre><code>requires* { at ↦ 1 }
ensures* { at ↦ 2 }</code></pre>
<p class="aside">This is about the raw memory the function takes and gives back.</p>
<ul class="statements">
<li>its source says it always ends</li>
<li class="proved">Rattle proved that it never panics.</li>
<li class="refuted">Rattle refuted that it does no IO, such as for at = 0</li>
</ul>
<div class="comment">
<p>Cuts a <em>square</em> in <code>half</code>.</p>
<p><strong>Errors</strong></p>
<ol start="1">
<li><p>It has no side (<span class="address">https://example.com/sides</span>).</p></li>
<li><p>It is <strong>thin</strong>:</p>
<ul>
<li><p>very</p></li>
</ul></li>
</ol>
<pre><code>half(square, at)</code></pre>
</div>
</section>`);
  });

  it('names a type no word of its signature does on a line of its own', () =>
  {
    expect(formatDocsHtml(specPage)).toContain(`<p class="aside"><code>impl Shape for Square</code></p>
<pre><code>fn width(&amp;self) -&gt; Side</code></pre>
<pre><code>where T: core::cmp::Ord
ensures positive { result ≥ 1 }</code></pre>
<p class="aside">Also names: <code><a href="#type-acme__shapes.3a..3a.Square">acme__shapes::Square</a></code></p>
</section>`);
  });

  it('links no type the page lists no declaration of', () =>
  {
    expect(formatDocsHtml(narrowedSpecPage)).toContain('<pre><code>fn width(&amp;self) -&gt; Side</code></pre>');
    expect(formatDocsHtml(narrowedSpecPage)).not.toContain('Also names');
  });

  it('shows no empty comment', () =>
  {
    expect(formatEntry({ comment: ' \n ' })).not.toContain('class="comment"');
  });
});

describe('the anchor of an entry', () =>
{
  const findAnchor = (kind: DocsEntry['kind'], key: string): string | undefined =>
  {
    const html = formatDocsHtml(buildSpecPage({ entries: [buildSpecEntry({ kind: kind, key: key })] }));

    return listMatches(html, /<section class="entry" id="([^"]*)"/gu)[0];
  };

  it('is another one for each key and each kind', () =>
  {
    const keys = [
      'a::b',
      'a:b',
      'a.b',
      'a_b',
      'a-b',
      'a b',
      'a.3a.b',
      'a3ab',
      'a\u{1F600}b',
      'a\uD83Db',
      'a"b',
      'ab',
      '',
    ];
    const anchors = keys.flatMap((key) => [findAnchor('function', key), findAnchor('module', key)]);

    expect(new Set(anchors).size).toBe(keys.length * 2);
    expect(anchors.filter((anchor) => !/^[\w.-]+$/u.test(anchor ?? ''))).toEqual([]);
  });
});

describe('a page of hostile texts', () =>
{
  it.each(hostileTexts)('has the tags of a harmless one: %j', (text) =>
  {
    const withoutComments = (page: DocsPage): DocsPage =>
    {
      return { ...page, entries: page.entries.map((entry) => ({ ...entry, comment: null })) };
    };

    expect(listTags(withoutComments(buildHostilePage(text)))).toEqual(listTags(withoutComments(buildHostilePage('-'))));
  });

  it.each(hostileTexts)('has a comment of plain tags alone: %j', (text) =>
  {
    const tags = listMatches(formatEntry({ comment: text }), /<div class="comment">\n([^]*)\n<\/div>/gu)
      .flatMap((comment) => listMatches(comment, /<[^>]*>/gu));

    expect(tags.length).toBeGreaterThan(0);
    expect(tags.filter((tag) =>
    {
      return !/^<\/?(?:p|ul|ol|li|pre|code|strong|em|span)>$|^<ol start="\d+">$|^<span class="address">$/u.test(tag);
    })).toEqual([]);
  });
});
