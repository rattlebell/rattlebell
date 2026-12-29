import type { OfferedClause } from '@rattlebell/contract/contracts-document';

import { describe, expect, it } from 'vitest';

import { compareClauses } from './clause-changes.ts';
import { buildSpecClause, buildSpecFunction } from './contracts.fixtures.ts';

const noPositions = new Map<string, string>();

// Each as `ensures name: text`; the keyword ends in * for raw memory.
const parseClauses = (texts: string[]): OfferedClause[] =>
{
  return buildSpecFunction('acme__shapes::f', {
    clauses: texts.map((clauseText) =>
    {
      const [head = '', text = ''] = clauseText.split(': ');
      const [keyword = '', name = null] = head.split(' ');

      return buildSpecClause(keyword.replace('*', ''), text, { name: name, isAboutRawMemory: keyword.endsWith('*') });
    }),
  }).clauses;
};

const listChanges = (before: string[], after: string[]): string[] =>
{
  const changes = compareClauses(
    { clauses: parseClauses(before), positions: noPositions },
    { clauses: parseClauses(after), positions: noPositions },
  );

  return changes.map(({ tier, detail }) =>
  {
    switch (detail.kind)
    {
      case 'part-added':
        return `${tier}: ${detail.part.name} + ${detail.after}`;
      case 'part-removed':
        return `${tier}: ${detail.part.name} - ${detail.before}`;
      case 'part-changed':
        return `${tier}: ${detail.part.name} ${detail.before} ⇒ ${detail.after}`;
    }
  });
};

describe('compareClauses', () =>
{
  it.each([
    { title: 'another split into clauses', before: ['ensures: A × B'], after: ['ensures: B', 'ensures: A'] },
    { title: 'another name of a promise', before: ['ensures sized: A'], after: ['ensures length: A'] },
    { title: 'a comment', before: ['ensures: A'], after: ['ensures: A -- always'] },
    { title: 'a clause that says nothing', before: [], after: ['ensures: ⊤', 'requires: P → ⊤'] },
    { title: 'a claim made twice', before: ['ensures: A'], after: ['ensures: A', 'ensures: A'] },
  ])('finds no change in $title', ({ before, after }) =>
  {
    expect(listChanges(before, after)).toEqual([]);
  });

  it.each([
    { title: 'a new promise', before: [], after: ['ensures: A'], changes: ['added: ensures + A'] },
    { title: 'a lost promise', before: ['ensures: A'], after: [], changes: ['weaker: ensures - A'] },
    {
      title: 'a lost part of a promise',
      before: ['always: A × B'],
      after: ['always: A'],
      changes: ['weaker: always - B'],
    },
    { title: 'a new demand', before: [], after: ['requires: A'], changes: ['weaker: requires + A'] },
    { title: 'a lost demand', before: ['requires: A'], after: [], changes: ['note: requires - A'] },
    {
      title: 'a promise under one more premise',
      before: ['ensures: A'],
      after: ['ensures: P → A'],
      changes: ['weaker: ensures A ⇒ P → A'],
    },
    {
      title: 'a promise under one premise less',
      before: ['ensures: P → A'],
      after: ['ensures: A'],
      changes: ['note: ensures P → A ⇒ A'],
    },
    {
      title: 'a demand under one more premise',
      before: ['requires: A'],
      after: ['requires: P → A'],
      changes: ['note: requires A ⇒ P → A'],
    },
    {
      title: 'a demand under one premise less',
      before: ['requires: P → A'],
      after: ['requires: A'],
      changes: ['weaker: requires P → A ⇒ A'],
    },
    {
      title: 'other premises',
      before: ['ensures: P → A'],
      after: ['ensures: Q → A'],
      changes: ['unknown: ensures P → A ⇒ Q → A'],
    },
    {
      title: 'another text of a promise',
      before: ['ensures: a ≤ 1'],
      after: ['ensures: a ≤ 2'],
      changes: ['unknown: ensures a ≤ 1 ⇒ a ≤ 2'],
    },
    {
      title: 'a clause whose keyword says nothing of its order',
      before: ['panics_only_if: A'],
      after: ['total_if: B'],
      changes: ['unknown: total_if + B', 'unknown: panics_only_if - A'],
    },
    {
      title: 'the same text about raw memory',
      before: ['ensures: A'],
      after: ['ensures*: A'],
      changes: ['added: ensures* + A', 'weaker: ensures - A'],
    },
    {
      title: 'the same text about the calls of the system',
      before: ['ensures: A'],
      after: ['ensures io: A'],
      changes: ['added: ensures io + A', 'weaker: ensures - A'],
    },
    // A text not read in parts does not tell which of two asks for more.
    {
      title: 'a clause that does not split',
      before: ['ensures: A × B'],
      after: ['ensures: A × (B'],
      changes: ['unknown: ensures A × B ⇒ A × (B'],
    },
    {
      title: 'a clause that does not split against none',
      before: ['ensures: (A'],
      after: [],
      changes: ['weaker: ensures - (A'],
    },
  ])('judges $title', ({ before, after, changes }) =>
  {
    expect(listChanges(before, after)).toEqual(changes);
  });
});
