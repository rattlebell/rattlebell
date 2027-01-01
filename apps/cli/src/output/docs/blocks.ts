import type { DocsCoverage } from '@rattlebell/contract/coverage-command';

import type { DocsEntry, DocsFinding, DocsListing, DocsPage } from '../../resolve/docs/page.ts';
import type { Block, RichText } from '../blocks.ts';

import { formatCompilerText } from '@rattlebell/contract/compilers';
import { toOneLine } from '@rattlebell/contract/foreign-text';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import { formatCount } from '../../lib/format-count.ts';
import { formatSourcePlace } from '../../resolve/answer-text.ts';
import { buildOriginText } from '../../resolve/docs/page.ts';
import { buildAside, buildNote } from '../blocks.ts';
import { listContractParts } from './contract-parts.ts';

const listQuoteBlocks = (text: string | null): Block[] =>
{
  return text === null || text.trim() === '' ? [] : [{ kind: 'quote', text: text }];
};

// Each text on one line, so none of them forms a line of its own.
const listNoteBlocks = (texts: string[], buildLine: (line: string) => RichText): Block[] =>
{
  return texts.length === 0 ? [] : [buildNote(...texts.map((text) => buildLine(toOneLine(text))))];
};

const listPlainBlocks = (texts: string[]): Block[] =>
{
  return listNoteBlocks(texts, (line) => line);
};

const listAsideBlocks = (texts: string[]): Block[] =>
{
  return listNoteBlocks(texts, buildAside);
};

const buildFindingLine = (finding: DocsFinding): RichText =>
{
  switch (finding.state)
  {
    case 'proved':
      return [{ role: 'done', text: toOneLine(finding.text) }];
    case 'refuted':
      return [{ role: 'broken', text: toOneLine(finding.text) }];
  }
};

// A titled part of an entry; none without a block in it.
const listPartBlocks = (title: string, body: Block[]): Block[] =>
{
  return body.length === 0 ? [] : [{ kind: 'section', title: title, body: body }];
};

const listContractBlocks = (entry: Pick<DocsEntry, 'bounds' | 'clauses' | 'marks' | 'findings'>): Block[] =>
{
  return [
    ...listContractParts(entry).flatMap((part) =>
    {
      return [...listQuoteBlocks(part.text), ...listAsideBlocks(part.note === null ? [] : [part.note])];
    }),
    ...listPlainBlocks(entry.marks),
    ...(entry.findings.length === 0 ? [] : [buildNote(...entry.findings.map(buildFindingLine))]),
  ];
};

// The signature and the comment of a stranger stand as quotes below titles of bell, so no line of them passes for one of
// the contract.
export const listEntryPartBlocks = (
  entry: Pick<DocsEntry, 'kind' | 'bounds' | 'clauses' | 'marks' | 'findings' | 'comment'> & {
    code: { text: string; } | null;
  },
): Block[] =>
{
  return [
    ...listPartBlocks(
      entry.kind === 'function' ? 'Signature' : 'Declaration',
      listQuoteBlocks(entry.code?.text ?? null),
    ),
    ...listPartBlocks('Contract', listContractBlocks(entry)),
    ...listPartBlocks('Comment', listQuoteBlocks(entry.comment)),
  ];
};

const buildEntryBlock = (entry: DocsEntry): Block =>
{
  return {
    kind: 'section',
    title: toOneLine(`${entry.kind} ${entry.path}`),
    body: [
      ...listAsideBlocks(entry.implOf === null ? [] : [entry.implOf]),
      ...listEntryPartBlocks(entry),
    ],
  };
};

export const listDocsPathBlocks = (listing: DocsListing): Block[] =>
{
  return [
    buildNote(formatPackageVersionDisplayName(listing.name, listing.version)),
    buildNote(buildAside(buildOriginText(listing.origin, formatCompilerText(listing.compiler)))),
    listing.entries.length === 0
      ? buildNote('No public paths in this document')
      : {
        kind: 'table',
        header: null,
        rows: listing.entries.map(({ kind, path }) => [buildAside(kind), toOneLine(path)]),
      },
  ];
};

export const listDocsCoverageBlocks = (result: DocsCoverage): Block[] =>
{
  const { coverage, gaps } = result;
  const blocks = [
    buildNote(formatPackageVersionDisplayName(result.name, result.version)),
    buildNote(buildAside(buildOriginText(result.origin, formatCompilerText(result.compiler)))),
  ];

  if (coverage.total === 0)
  {
    return [...blocks, buildNote('No public functions in this selection')];
  }

  const total = formatCount(coverage.total, 'public function', 'public functions');
  blocks.push(buildNote(
    `${total} · ${coverage.withClauses} with clauses · ${coverage.withoutClauses} without clauses · ${coverage.incomplete} incomplete`,
  ));

  if (gaps.length > 0)
  {
    blocks.push({
      kind: 'table',
      header: null,
      rows: gaps.map((gap) => [
        gap.reason === 'incomplete' ? 'Incomplete' : 'No clauses',
        toOneLine(gap.path),
        buildAside(formatSourcePlace(gap.place)),
      ]),
    });
  }

  blocks.push(buildNote(buildAside('These counts say nothing about the strength or proof of a contract.')));

  return blocks;
};

export const listDocsBlocks = (page: DocsPage): Block[] =>
{
  return [
    ...listPlainBlocks([page.title]),
    ...listPlainBlocks(page.lead),
    ...page.entries.map(buildEntryBlock),
    ...listAsideBlocks(page.notes),
  ];
};
