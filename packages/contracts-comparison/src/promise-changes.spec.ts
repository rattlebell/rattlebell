import { describe, expect, it } from 'vitest';

import type { SpecFunctionFields } from '@rattlebell/contract/contracts-document.fixtures';

import { buildSpecClause, buildSpecFunction } from '@rattlebell/contract/contracts-document.fixtures';

import { comparePromises } from './promise-changes.ts';

const listChanges = (before: SpecFunctionFields, after: SpecFunctionFields): string[] =>
{
  return comparePromises({
    before: buildSpecFunction('acme__shapes::f', before),
    after: buildSpecFunction('acme__shapes::f', after),
    canStemFromCompilers: false,
  }).map(({ tier, detail }) => `${tier}: ${detail.before} ⇒ ${detail.after}`);
};

const unpromised = {};
const panicFree = { isPanicFree: true };
const total = { isTotal: true, isPanicFree: true };
const noIo = {};
const confined = { clauses: [buildSpecClause('ensures', 'A', { name: 'io' })] };
// It promises nothing on what its IO does.
const demandAlone = { clauses: [buildSpecClause('requires', 'A', { name: 'io' })] };
const alwaysConfined = { clauses: [...demandAlone.clauses, buildSpecClause('always', 'A', { name: 'io' })] };
const unconfined = { isUnconfined: true };
const unread = { isComplete: false };

describe('comparePromises', () =>
{
  it.each([
    { before: total, after: panicFree, change: 'weaker: total ⇒ panic-free' },
    { before: total, after: unpromised, change: 'weaker: total ⇒ unpromised' },
    { before: panicFree, after: unpromised, change: 'weaker: panic-free ⇒ unpromised' },
    { before: unpromised, after: panicFree, change: 'added: unpromised ⇒ panic-free' },
    { before: panicFree, after: total, change: 'added: panic-free ⇒ total' },
    { before: noIo, after: confined, change: 'weaker: no-io ⇒ confined' },
    { before: noIo, after: unconfined, change: 'weaker: no-io ⇒ unconfined' },
    { before: confined, after: unconfined, change: 'weaker: confined ⇒ unconfined' },
    { before: unconfined, after: confined, change: 'added: unconfined ⇒ confined' },
    { before: confined, after: noIo, change: 'added: confined ⇒ no-io' },
    { before: noIo, after: demandAlone, change: 'weaker: no-io ⇒ unconfined' },
    { before: demandAlone, after: alwaysConfined, change: 'added: unconfined ⇒ confined' },
    { before: {}, after: { isAssumed: true }, change: 'weaker: checked ⇒ assumed' },
    { before: { isAssumed: true }, after: {}, change: 'added: assumed ⇒ checked' },
    // It can hold a clause on IO that nobody read.
    { before: unconfined, after: unread, change: 'added: unconfined ⇒ confined' },
    { before: unread, after: unconfined, change: 'weaker: confined ⇒ unconfined' },
  ])('gives $change', ({ before, after, change }) =>
  {
    expect(listChanges(before, after)).toEqual([change]);
  });

  it('says nothing of the IO of two functions no mark makes unconfined where one did not read whole', () =>
  {
    expect(listChanges({ ...unread, ...confined }, noIo)).toEqual([]);
    expect(listChanges(noIo, { ...unread, ...confined })).toEqual([]);
    expect(listChanges(demandAlone, { ...unread, ...demandAlone })).toEqual([]);
  });

  it('compares each promise by itself', () =>
  {
    expect(listChanges({ ...total, ...unconfined }, { isAssumed: true })).toEqual([
      'weaker: total ⇒ unpromised',
      'weaker: checked ⇒ assumed',
      'added: unconfined ⇒ no-io',
    ]);
  });
});
