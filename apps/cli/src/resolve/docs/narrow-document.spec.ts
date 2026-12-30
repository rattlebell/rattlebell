import type { ContractsDocument } from '@rattlebell/contract/contracts-document';

import { describe, expect, it } from 'vitest';

import { contractsDocumentSchema } from '@rattlebell/contract/contracts-document';

import { recordedDocuments } from '../../testing/recorded-documents.ts';
import { listDocumentPaths, narrowDocument } from './narrow-document.ts';

const { shapes, base64, hex } = recordedDocuments;

// The paths of all that stays; null where nothing matches.
const listNarrowedPaths = (document: ContractsDocument, path: string): string[] | null =>
{
  const narrowed = narrowDocument(document, path);

  return narrowed.success
    ? [...narrowed.value.functions, ...narrowed.value.types].map((declaration) => declaration.path)
    : null;
};

const [squareWidth] = shapes.functions.filter((entry) => entry.owner?.kind === 'impl');

// An impl for a type of another package, for a trait in a module of this one.
const foreignTypeDocument = contractsDocumentSchema.parse({
  ...shapes,
  functions: [{
    ...squareWidth,
    path: '<alloc::vec::Vec<T> as acme__shapes::sides::Sides>::count',
    name: 'count',
    owner: { kind: 'impl', type: 'alloc::vec::Vec<T>', trait: 'acme__shapes::sides::Sides' },
  }],
});

describe('listDocumentPaths', () =>
{
  it('lists every kind and uses the path of a method as a person names it', () =>
  {
    const entries = listDocumentPaths(shapes);

    expect(entries).toContainEqual({ kind: 'module', path: 'acme__shapes' });
    expect(entries).toContainEqual({ kind: 'type', path: 'acme__shapes::Square' });
    expect(entries).toContainEqual({ kind: 'trait', path: 'acme__shapes::Shape' });
    expect(entries).toContainEqual({ kind: 'function', path: 'acme__shapes::Square::width' });
    expect(entries).toContainEqual({ kind: 'function', path: 'acme__shapes::Grid::row_width' });
    expect(listDocumentPaths(foreignTypeDocument)).toContainEqual({
      kind: 'function',
      path: 'alloc::vec::Vec::count',
    });
  });

  it('lists one path for matching methods of two traits and selects both with it', () =>
  {
    const document = contractsDocumentSchema.parse({
      ...shapes,
      types: [],
      functions: ['Shape', 'SizedShape'].map((name) =>
      {
        return {
          ...squareWidth,
          path: `<acme__shapes::Square as acme__shapes::${name}>::width`,
          compilerPath: `acme__shapes::impl-${name}-for-Square::width`,
          owner: { kind: 'impl', type: 'acme__shapes::Square', trait: `acme__shapes::${name}` },
        };
      }),
    });
    const path = 'acme__shapes::Square::width';

    expect(listDocumentPaths(document).filter((entry) => entry.kind === 'function')).toEqual([
      { kind: 'function', path: path },
    ]);
    expect(listNarrowedPaths(document, path)).toHaveLength(2);
  });

  it('lists each path once per kind and accepts every listed path as a filter', () =>
  {
    for (const document of [...Object.values(recordedDocuments), foreignTypeDocument])
    {
      const entries = listDocumentPaths(document);

      expect(new Set(entries.map(({ kind, path }) => `${kind} ${path}`)).size).toBe(entries.length);

      for (const { path } of entries)
      {
        expect(listNarrowedPaths(document, path), path).not.toBeNull();
      }
    }
  });
});

describe('narrowDocument', () =>
{
  it.each([
    { path: 'half', paths: ['acme__shapes::half'] },
    { path: 'acme__shapes::half', paths: ['acme__shapes::half'] },
    { path: '@acme/shapes::half', paths: ['acme__shapes::half'] },
    { path: '::half', paths: ['acme__shapes::half'] },
    { path: 'Ten', paths: ['acme__shapes::Ten'] },
    { path: 'Square', paths: ['<acme__shapes::Square as acme__shapes::Shape>::width', 'acme__shapes::Square'] },
    { path: 'Square::width', paths: ['<acme__shapes::Square as acme__shapes::Shape>::width'] },
    { path: 'Shape', paths: ['acme__shapes::Shape::width'] },
    { path: 'width', paths: ['acme__shapes::Shape::width', '<acme__shapes::Square as acme__shapes::Shape>::width'] },
    { path: 'Grid::row_width', paths: ['acme__shapes::Grid<T, WIDTH>::row_width'] },
  ])('keeps what $path names and all below it', (testCase) =>
  {
    expect(listNarrowedPaths(shapes, testCase.path)).toEqual(testCase.paths);
  });

  it('takes each path a document holds', () =>
  {
    for (const document of Object.values(recordedDocuments))
    {
      for (const declaration of [...document.functions, ...document.types])
      {
        expect(listNarrowedPaths(document, declaration.path)).toContain(declaration.path);
      }
    }
  });

  it.each(['acme__shapes', '@acme/shapes'])('keeps the whole document for its crate %s', (path) =>
  {
    expect(narrowDocument(shapes, path)).toEqual({ success: true, value: shapes });
  });

  it('keeps a module with its types and the functions of their impls, wherever an impl stands', () =>
  {
    expect(listNarrowedPaths(base64, 'config')).toEqual([
      '<rattlebell__base64::config::Config as std::fmt::Debug>::fmt',
      'rattlebell__base64::config::encode',
      'rattlebell__base64::config::decode',
      'rattlebell__base64::config::Config::decode',
      'rattlebell__base64::config::Config::encode',
      'rattlebell__base64::config::Config',
    ]);
  });

  it('leaves every other field as it is', () =>
  {
    const narrowed = narrowDocument(hex, 'codec::decode');

    expect(narrowed).toEqual({
      success: true,
      value: { ...hex, functions: hex.functions.filter((entry) => entry.name === 'decode'), types: [] },
    });
  });

  it.each(['sides', 'Vec', 'Vec::count', 'alloc::vec::Vec::count', 'sides::alloc::vec::Vec'])(
    'finds an impl for a type of another package by %s',
    (path) =>
    {
      expect(listNarrowedPaths(foreignTypeDocument, path)).toEqual([
        '<alloc::vec::Vec<T> as acme__shapes::sides::Sides>::count',
      ]);
    },
  );

  it.each([
    { path: 'codex', closestPath: 'rattlebell__hex::codec' },
    { path: 'DecodeError::fnt', closestPath: 'rattlebell__hex::codec::DecodeError::fmt' },
    { path: 'DecodeErorr', closestPath: 'rattlebell__hex::codec::DecodeError' },
    { path: '@rattlebell/hex::codec::decod', closestPath: 'rattlebell__hex::codec::decode' },
    { path: 'codec::', closestPath: null },
    { path: '', closestPath: null },
    { path: '::', closestPath: null },
    { path: 'frobnicate', closestPath: null },
  ])('answers $closestPath for $path, which names nothing', (testCase) =>
  {
    expect(narrowDocument(hex, testCase.path)).toEqual({
      success: false,
      error: { closestPath: testCase.closestPath },
    });
  });

  it('names only closest paths that name something', () =>
  {
    const narrowed = narrowDocument(foreignTypeDocument, 'Vec::cuont');

    expect(narrowed).toEqual({ success: false, error: { closestPath: 'alloc::vec::Vec::count' } });
    expect(listNarrowedPaths(foreignTypeDocument, 'alloc::vec::Vec::count')).toHaveLength(1);
  });
});
