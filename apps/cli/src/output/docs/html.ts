import type { DocCommentSpan } from '../../resolve/docs/doc-comment-spans.ts';
import type { DocCommentBlock } from '../../resolve/docs/doc-comment.ts';
import type { DocsEntry, DocsPage } from '../../resolve/docs/page.ts';

import { computeIntegrity } from '@rattlebell/archive/integrity';

import { parseDocComment } from '../../resolve/docs/doc-comment.ts';
import { linkTypes } from '../../resolve/docs/type-links.ts';
import { PATH_SEPARATOR } from '../../resolve/rattle-paths.ts';
import { listContractParts } from './contract-parts.ts';
import { DOCS_SCRIPT, DOCS_STYLE } from './html-assets.ts';

const characterReferences: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

// Safe in an element and in a quoted attribute.
const escapeHtml = (text: string): string =>
{
  return text.replaceAll(/[&<>"']/gu, (character) => characterReferences[character] ?? '');
};

// The id of an entry and the fragment that leads to it, such as `function-acme__shapes.3a..3a.half`. The points around a
// code point are no character an id keeps, so no two keys share an id.
const toAnchor = (entry: Pick<DocsEntry, 'kind' | 'key'>): string =>
{
  const key = entry.key.replaceAll(/[^A-Za-z0-9_-]/gu, (character) => `.${character.codePointAt(0)?.toString(16)}.`);

  return `${entry.kind}-${key}`;
};

// A long path breaks behind a separator first.
const formatPath = (path: string): string =>
{
  return path.split(PATH_SEPARATOR).map(escapeHtml).join(`${PATH_SEPARATOR}<wbr>`);
};

const formatSpans = (spans: DocCommentSpan[]): string =>
{
  return spans.map((span) =>
  {
    switch (span.kind)
    {
      case 'text':
        return escapeHtml(span.text);
      case 'code':
        return `<code>${escapeHtml(span.text)}</code>`;
      case 'address':
        return `<span class="address">${escapeHtml(span.text)}</span>`;
      case 'strong':
        return `<strong>${formatSpans(span.spans)}</strong>`;
      case 'emphasis':
        return `<em>${formatSpans(span.spans)}</em>`;
    }
  }).join('');
};

const formatCommentBlocks = (blocks: DocCommentBlock[]): string =>
{
  return blocks.map((block) =>
  {
    switch (block.kind)
    {
      case 'paragraph':
        return `<p>${formatSpans(block.spans)}</p>`;
      case 'heading':
        return `<p><strong>${formatSpans(block.spans)}</strong></p>`;
      case 'list':
      {
        const items = block.items.map((item) => `<li>${formatCommentBlocks(item)}</li>`).join('\n');

        return block.firstNumber === null
          ? `<ul>\n${items}\n</ul>`
          : `<ol start="${block.firstNumber}">\n${items}\n</ol>`;
      }
      case 'code-block':
        return `<pre><code>${escapeHtml(block.text)}</code></pre>`;
    }
  }).join('\n');
};

// The path of each type the document declares.
const listTypePaths = (entries: DocsEntry[]): Set<string> =>
{
  const declaredTypes = entries.filter((entry) => entry.kind === 'type' && entry.code !== null);

  return new Set(declaredTypes.map((entry) => entry.path));
};

const formatTypeLink = (text: string, typePath: string): string =>
{
  return `<a href="#${toAnchor({ kind: 'type', key: typePath })}">${escapeHtml(text)}</a>`;
};

type CodeElements = {
  // The signature or the declaration.
  code: string;
  // The links to the types no word of the code names; empty where it names all of them.
  otherTypes: string;
};

const formatCodeElements = (code: DocsEntry['code'], typePaths: ReadonlySet<string>): CodeElements =>
{
  if (code === null)
  {
    return { code: '', otherTypes: '' };
  }

  const linked = linkTypes({ text: code.text, uses: code.uses, typePaths: typePaths });
  const parts = linked.parts.map((part) =>
  {
    return part.typePath === null ? escapeHtml(part.text) : formatTypeLink(part.text, part.typePath);
  });
  const otherLinks = linked.otherTypePaths.map((typePath) => `<code>${formatTypeLink(typePath, typePath)}</code>`);

  return {
    code: `<pre><code>${parts.join('')}</code></pre>`,
    otherTypes: otherLinks.length === 0 ? '' : `<p class="aside">Also names: ${otherLinks.join(', ')}</p>`,
  };
};

const listContractElements = (entry: DocsEntry): string[] =>
{
  const elements = listContractParts(entry).flatMap((part) =>
  {
    const text = `<pre><code>${escapeHtml(part.text)}</code></pre>`;

    return part.note === null ? [text] : [text, `<p class="aside">${escapeHtml(part.note)}</p>`];
  });
  const statements = [
    ...entry.marks.map((mark) => `<li>${escapeHtml(mark)}</li>`),
    ...entry.findings.map((finding) => `<li class="${finding.state}">${escapeHtml(finding.text)}</li>`),
  ];

  return statements.length === 0
    ? elements
    : [...elements, `<ul class="statements">\n${statements.join('\n')}\n</ul>`];
};

const formatComment = (comment: string): string =>
{
  const elements = formatCommentBlocks(parseDocComment(comment));

  return elements === '' ? '' : `<div class="comment">\n${elements}\n</div>`;
};

const formatEntry = (entry: DocsEntry, typePaths: ReadonlySet<string>): string =>
{
  const anchor = toAnchor(entry);
  const headingTag = `h${entry.depth + 1}`;
  const { code, otherTypes } = formatCodeElements(entry.code, typePaths);
  const elements = [
    `<${headingTag}><span class="kind">${entry.kind}</span> <a href="#${anchor}"><code class="path">${
      formatPath(entry.path)
    }</code></a></${headingTag}>`,
    entry.implOf === null ? '' : `<p class="aside"><code>${escapeHtml(entry.implOf)}</code></p>`,
    code,
    ...listContractElements(entry),
    otherTypes,
    entry.comment === null ? '' : formatComment(entry.comment),
  ];

  return `<section class="entry" id="${anchor}">
${elements.filter((element) => element !== '').join('\n')}
</section>`;
};

// Below its module an entry goes without the path of the module, so the names stand below one another.
const listIndexItems = (entries: DocsEntry[]): string[] =>
{
  let moduleStart = '';

  return entries.map((entry) =>
  {
    if (entry.kind === 'module')
    {
      moduleStart = `${entry.path}${PATH_SEPARATOR}`;
    }

    const name = entry.path.startsWith(moduleStart) ? entry.path.slice(moduleStart.length) : entry.path;

    return `<li data-depth="${entry.depth}"><a href="#${toAnchor(entry)}">${formatPath(name)}</a></li>`;
  });
};

// Only the script can search, so it shows the field.
const formatIndex = (entries: DocsEntry[]): string =>
{
  return `<nav class="index" aria-label="Index">
<div class="search" id="search" role="search" hidden>
<label for="search-field">Search the names</label>
<input type="search" id="search-field" autocomplete="off" autocapitalize="none" spellcheck="false">
<p id="search-matches" role="status" aria-live="polite"></p>
</div>
<ul>
${listIndexItems(entries).join('\n')}
</ul>
</nav>`;
};

const formatContentPolicy = (): string =>
{
  const encoder = new TextEncoder();

  return [
    `default-src 'none'`,
    `script-src '${computeIntegrity(encoder.encode(DOCS_SCRIPT))}'`,
    `style-src '${computeIntegrity(encoder.encode(DOCS_STYLE))}'`,
    `base-uri 'none'`,
    `form-action 'none'`,
  ].join('; ');
};

export const formatDocsHtml = (page: DocsPage): string =>
{
  const typePaths = listTypePaths(page.entries);
  const content = [
    `<h1>${escapeHtml(page.title)}</h1>`,
    ...page.lead.map((sentence) => `<p class="lead">${escapeHtml(sentence)}</p>`),
    ...page.entries.map((entry) => formatEntry(entry, typePaths)),
    `<footer class="notes">
${page.notes.map((note) => `<p>${escapeHtml(note)}</p>`).join('\n')}
</footer>`,
  ];

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${formatContentPolicy()}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(page.title)}</title>
<style>${DOCS_STYLE}</style>
</head>
<body>
<a class="skip" href="#content">Skip to the content</a>
<div${page.entries.length === 0 ? '' : ' class="layout"'}>
${page.entries.length === 0 ? '' : formatIndex(page.entries)}
<main id="content" tabindex="-1">
${content.join('\n')}
</main>
</div>
<script>${DOCS_SCRIPT}</script>
</body>
</html>
`;
};
