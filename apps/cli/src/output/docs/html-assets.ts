// The style and the script of the HTML form of bell docs. The policy of the page names both by their hash, so no text of
// a page may ever enter them.

// Each color stands on --page and on --panel with a contrast of at least 4.5, and --edge, for borders alone, of 3.
export const DOCS_STYLE = `
:root {
  color-scheme: light dark;
  --page: #ffffff;
  --panel: #f4f5f1;
  --text: #1b1f1a;
  --muted: #555d54;
  --line: #d5d9d1;
  --edge: #7a8278;
  --link: #0a5a9c;
  --proved: #1a6838;
  --refuted: #ad2317;
  --code-font: ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
}

@media (prefers-color-scheme: dark) {
  :root {
    --page: #14171a;
    --panel: #1d2225;
    --text: #e3e7e4;
    --muted: #a4aea8;
    --line: #353c40;
    --edge: #78837d;
    --link: #8dbdf2;
    --proved: #7dcd99;
    --refuted: #f49a90;
  }
}

* {
  box-sizing: border-box;
}

[hidden] {
  display: none !important;
}

html {
  -webkit-text-size-adjust: 100%;
  text-size-adjust: 100%;
}

body {
  margin: 0;
  background: var(--page);
  color: var(--text);
  font: 1rem/1.6 system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif;
  overflow-wrap: anywhere;
}

a {
  color: var(--link);
  text-underline-offset: 0.2em;
}

:focus-visible {
  outline: 2px solid var(--link);
  outline-offset: 2px;
}

code,
pre {
  font-family: var(--code-font);
  font-size: 0.875rem;
}

.skip {
  position: absolute;
  left: 1rem;
  top: -4rem;
  z-index: 1;
  padding: 0.5rem 1rem;
  background: var(--page);
}

.skip:focus {
  top: 1rem;
}

main {
  padding: 2rem 1.25rem 4rem;
}

main > * {
  max-width: 48rem;
}

.index {
  max-height: 45vh;
  overflow-y: auto;
  border-bottom: 1px solid var(--line);
  background: var(--panel);
}

.search {
  position: sticky;
  top: 0;
  padding: 1rem 1.25rem 0.5rem;
  background: var(--panel);
}

.search label {
  display: block;
  font-size: 0.875rem;
  font-weight: 600;
}

.search input {
  width: 100%;
  margin-top: 0.25rem;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--edge);
  border-radius: 0.375rem;
  background: var(--page);
  color: var(--text);
  font: inherit;
}

.search p {
  min-height: 1.25rem;
  margin: 0.375rem 0 0;
  color: var(--muted);
  font-size: 0.8125rem;
  line-height: 1.25rem;
}

.index ul {
  margin: 0;
  padding: 0.5rem 1.25rem 1.5rem;
  list-style: none;
}

.index a {
  display: block;
  padding: 0.25rem 0.5rem;
  border-radius: 0.25rem;
  color: var(--text);
  font-family: var(--code-font);
  font-size: 0.8125rem;
  line-height: 1.4;
  text-decoration: none;
}

.index a:hover {
  color: var(--link);
  text-decoration: underline;
}

.index a:focus-visible {
  outline-offset: -2px;
}

.index [data-depth="1"]:not(:first-child) {
  margin-top: 1rem;
}

.index [data-depth="1"] a {
  font-weight: 700;
}

.index [data-depth="2"] {
  padding-left: 0.75rem;
}

.index [data-depth="3"] {
  padding-left: 1.75rem;
}

h1 {
  margin: 0 0 1rem;
  font-size: 1.875rem;
  line-height: 1.25;
}

.lead {
  margin: 0 0 0.5rem;
  color: var(--muted);
}

.entry {
  margin-top: 2.5rem;
  scroll-margin-top: 1rem;
}

.entry h2,
.entry h3,
.entry h4 {
  margin: 0 0 0.75rem;
  line-height: 1.4;
}

.entry h2 {
  margin-top: 4rem;
  padding-bottom: 0.5rem;
  border-bottom: 1px solid var(--line);
  font-size: 1.375rem;
}

.entry h3 {
  font-size: 1.125rem;
}

.entry h4 {
  font-size: 1rem;
}

.entry h2 code,
.entry h3 code,
.entry h4 code {
  font-size: 0.9375em;
}

.entry h2 a,
.entry h3 a,
.entry h4 a {
  color: inherit;
  text-decoration: none;
}

.entry h2 a:hover,
.entry h3 a:hover,
.entry h4 a:hover {
  text-decoration: underline;
}

.entry:target h2,
.entry:target h3,
.entry:target h4 {
  box-shadow: -0.75rem 0 var(--page), -1rem 0 var(--link);
}

.kind {
  color: var(--muted);
  font-size: 0.8125rem;
  font-weight: 400;
}

.entry p {
  margin: 0.75rem 0;
}

.entry pre {
  margin: 0.75rem 0;
  padding: 0.75rem 1rem;
  border-radius: 0.375rem;
  background: var(--panel);
  line-height: 1.55;
  white-space: pre-wrap;
}

/* The contract right below a signature is one panel with it. */
.entry > pre + pre {
  margin-top: -1.125rem;
  padding-top: 0.375rem;
  border-top-left-radius: 0;
  border-top-right-radius: 0;
}

.entry .aside {
  color: var(--muted);
  font-size: 0.875rem;
}

.statements {
  margin: 0.75rem 0;
  padding: 0;
  list-style: none;
}

.statements li {
  position: relative;
  padding-left: 1.5rem;
}

.statements li::before {
  position: absolute;
  left: 0.25rem;
  color: var(--muted);
  content: "\\2022";
}

.statements .proved::before {
  color: var(--proved);
  content: "\\2713";
  font-weight: 700;
}

.statements .refuted::before {
  color: var(--refuted);
  content: "\\2717";
  font-weight: 700;
}

.comment {
  margin-top: 1rem;
  padding-left: 1rem;
  border-left: 3px solid var(--line);
}

.comment ul,
.comment ol {
  margin: 0.75rem 0;
  padding-left: 1.75rem;
}

.comment li > p {
  margin: 0.25rem 0;
}

.address {
  padding: 0.0625rem 0.25rem;
  border: 1px dashed var(--edge);
  border-radius: 0.25rem;
  font-family: var(--code-font);
  font-size: 0.8125rem;
}

.notes {
  margin-top: 4rem;
  padding-top: 1rem;
  border-top: 1px solid var(--line);
  color: var(--muted);
  font-size: 0.875rem;
}

@media (min-width: 60rem) {
  .layout {
    display: grid;
    grid-template-columns: minmax(16rem, 22rem) minmax(0, 1fr);
  }

  .index {
    position: sticky;
    top: 0;
    height: 100vh;
    max-height: none;
    border-right: 1px solid var(--line);
    border-bottom: 0;
  }

  main {
    padding: 3rem 3rem 6rem;
  }
}

@media print {
  .index {
    display: none;
  }

  .layout {
    display: block;
  }
}
`;

export const DOCS_SCRIPT = `
{
  const search = document.getElementById('search');
  const field = document.getElementById('search-field');
  const matches = document.getElementById('search-matches');

  const rows = Array.from(document.querySelectorAll('.index a'), (link) =>
  {
    const item = link.closest('li');
    const entry = document.getElementById(link.hash.slice(1));

    return {
      item: item,
      entry: entry,
      depth: Number(item.dataset.depth),
      name: entry.querySelector('.path').textContent.toLowerCase(),
    };
  });

  const filterRows = () =>
  {
    const words = field.value.toLowerCase().split(' ').filter((word) => word !== '');
    let matchCount = 0;
    let shownDepth = 0;

    // From the end, so an entry also stays for a match below it, which says where the match stands.
    for (const row of rows.slice().reverse())
    {
      const isMatch = words.every((word) => row.name.includes(word));
      const isShown = isMatch || row.depth < shownDepth;

      row.item.hidden = !isShown;
      row.entry.hidden = !isShown;
      matchCount += isMatch ? 1 : 0;
      shownDepth = isShown ? row.depth : shownDepth;
    }

    matches.textContent = words.length === 0 ? '' : 'Matches: ' + matchCount + ' of ' + rows.length;
  };

  // A link and the back button can lead to an entry the search hides.
  const showTarget = (hash) =>
  {
    const target = document.getElementById(hash.slice(1));

    if (target !== null && target.hidden)
    {
      field.value = '';
      filterRows();
      target.scrollIntoView();
    }
  };

  if (search !== null)
  {
    search.hidden = false;
    field.addEventListener('input', filterRows);
    window.addEventListener('hashchange', () => showTarget(location.hash));
    document.addEventListener('click', (event) =>
    {
      const link = event.target.closest('a');

      if (link !== null)
      {
        showTarget(link.hash);
      }
    });
  }
}
`;
