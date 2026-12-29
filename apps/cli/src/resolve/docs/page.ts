import type { TypeUse } from '@rattlebell/contract/contracts-document';

import type { LoadedContracts } from '../loaded-contracts.ts';

export type DocsClause = {
  // As Rattle writes it, such as `ensures positive { result ≥ 1 }`.
  text: string;
  // What a reader has to know to read it rightly, such as that it is about raw memory; null for most.
  note: string | null;
};

export type DocsFinding = {
  state: 'proved' | 'refuted';
  text: string;
};

export type DocsEntry = {
  kind: 'module' | 'type' | 'trait' | 'function';
  // Of its heading: 1 for a module, 2 for what stands in one, 3 for a function of a type or a trait.
  depth: 1 | 2 | 3;
  // No other entry of the kind has it: the compiler path of a function, the path of every other entry.
  key: string;
  // As a person names it.
  path: string;
  // Such as `impl Shape for Square`; null but for a function of an impl.
  implOf: string | null;
  // The signature of a function or the declaration of a type, of one or more lines, with the types it names; null where
  // the document has neither.
  code: { text: string; uses: TypeUse[]; } | null;
  // Such as `T: core::cmp::Ord`; empty where the code says all of them.
  bounds: string[];
  clauses: DocsClause[];
  // In words, such as `always ends` or `may do any IO`.
  marks: string[];
  findings: DocsFinding[];
  // The documentation comment as the source holds it, in Markdown of a stranger.
  comment: string | null;
};

// What every form of bell docs shows, in the order and in the words it shows it.
export type DocsPage = {
  title: string;
  // Below the title, a sentence each.
  lead: string[];
  // In reading order: each after the entry it belongs to.
  entries: DocsEntry[];
  // At the end, a sentence each: what the page does not say.
  notes: string[];
};

export type DocsPageSource = LoadedContracts & {
  // What the document was narrowed to; null for a whole one.
  path: string | null;
};

export const buildDocsPage = (source: DocsPageSource): DocsPage =>
{
  throw new Error(`Nothing builds a page of ${source.document.name} yet.`);
};
