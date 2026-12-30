import { describe, expect, it } from 'vitest';

import type { SpecFunctionFields } from '@rattlebell/contract/contracts-document.fixtures';

import { buildSpecClause, buildSpecField, buildSpecFunction } from '@rattlebell/contract/contracts-document.fixtures';

import { compareFunctions } from './function-changes.ts';

type FunctionChange = ReturnType<typeof compareFunctions>[number];

const compareFields = (
  before: SpecFunctionFields,
  after: SpecFunctionFields,
  haveCompilersChanged = false,
): FunctionChange[] =>
{
  return compareFunctions({
    before: buildSpecFunction('acme__shapes::f', before),
    after: buildSpecFunction('acme__shapes::f', after),
    haveCompilersChanged: haveCompilersChanged,
  });
};

const listKinds = (changes: FunctionChange[]): string[] =>
{
  return changes.map(({ tier, detail, canStemFromCompilers }) =>
  {
    const subject = 'part' in detail ? ` ${detail.part.kind}` : '';
    const promise = detail.kind === 'promise-changed' ? ` ${detail.promise}` : '';

    return `${tier} ${detail.kind}${subject}${promise}${canStemFromCompilers ? ' (compilers?)' : ''}`;
  });
};

const buildParameter = (written: string, resolved: string): NonNullable<SpecFunctionFields['parameters']>[number] =>
{
  return { name: 'a', passing: 'value', type: buildSpecField('a', written, resolved).type };
};

const ioClause = buildSpecClause('ensures', 'calls ≡ []', { name: 'io' });
const otherIoClause = buildSpecClause('ensures', 'calls ≡ [ read ]', { name: 'io' });
const ioDemand = buildSpecClause('requires', '[] ≡ io.old', { name: 'io' });
const traitOwner = { kind: 'trait' as const, trait: 'acme__shapes::Shape' };
const side = buildParameter('Side', 'u8');
const variadic = { name: null, passing: 'variadic' as const, type: null };
const unknownSignature = 'unknown part-changed signature';

describe('compareFunctions', () =>
{
  it('finds no change in another layout, place, or doc comment', () =>
  {
    const before = { signature: 'pub fn f(a: Side) -> u8', clauses: [buildSpecClause('ensures', 'A × B')] };
    const after = {
      signature: 'pub fn f(\n  a: Side,\n) -> u8',
      clauses: [buildSpecClause('ensures', '(B)\n  × A -- both', { name: 'both' })],
      docComment: 'It is new.',
      place: { path: 'src/f.rt', line: 7, column: 1 },
    };

    expect(compareFields(before, after)).toEqual([]);
  });

  it('knows nothing of another signature', () =>
  {
    expect(compareFields({ signature: 'pub fn f(a: u8)' }, { signature: 'pub fn f(a: u16)' }, true)).toEqual([{
      tier: 'unknown',
      detail: {
        kind: 'part-changed',
        part: { kind: 'signature', name: null },
        reading: 'written',
        before: 'pub fn f(a: u8)',
        after: 'pub fn f(a: u16)',
      },
      canStemFromCompilers: false,
    }]);
  });

  it.each([
    { title: 'one parameter more', before: [side], after: [side, side], change: 'breaking part-changed signature' },
    { title: 'one parameter less', before: [side], after: [], change: 'breaking part-changed signature' },
    // A call can have passed the new one before.
    { title: 'one more where any may follow', before: [variadic], after: [side, variadic], change: unknownSignature },
    { title: 'any that may follow', before: [side], after: [side, variadic], change: unknownSignature },
  ])('judges a signature with $title', ({ before, after, change }) =>
  {
    expect(listKinds(compareFields(
      { signature: 'pub fn f(old)', parameters: before },
      { signature: 'pub fn f(new)', parameters: after },
    ))).toEqual([change]);
  });

  it('sees that a name of the same signature stands for another type', () =>
  {
    const signature = 'pub fn f(a: Side, ...)';
    const before = { signature: signature, parameters: [buildParameter('Side', 'u8'), variadic] };
    const after = { signature: signature, parameters: [buildParameter('Side', 'u16'), variadic] };

    expect(compareFields(before, after, true)).toEqual([{
      tier: 'unknown',
      detail: {
        kind: 'part-changed',
        part: { kind: 'signature', name: null },
        reading: 'resolved',
        before: '(u8, ...) -> ()',
        after: '(u16, ...) -> ()',
      },
      canStemFromCompilers: true,
    }]);
  });

  it('sees another type of a const that only an impl writes', () =>
  {
    expect(listKinds(compareFields(
      { generics: [{ kind: 'const', name: 'N', type: 'u8' }] },
      { generics: [{ kind: 'const', name: 'N', type: 'u16' }] },
    ))).toEqual(['unknown part-changed signature']);
  });

  it.each([
    { bounds: [[], ['T: Ord']], haveCompilersChanged: false, change: 'weaker part-added bound' },
    { bounds: [['T: Ord'], []], haveCompilersChanged: false, change: 'note part-removed bound' },
    { bounds: [[], ['T: Ord']], haveCompilersChanged: true, change: 'unknown part-added bound (compilers?)' },
    { bounds: [['T: Ord'], []], haveCompilersChanged: true, change: 'unknown part-removed bound (compilers?)' },
  ])('judges the bounds $bounds as $change', ({ bounds, haveCompilersChanged, change }) =>
  {
    const [before = [], after = []] = bounds;

    expect(listKinds(compareFields({ bounds: before }, { bounds: after }, haveCompilersChanged))).toEqual([change]);
  });

  it('takes one bound in the place of another for two changes, and one that stands twice for one', () =>
  {
    expect(listKinds(compareFields({ bounds: ['T: Ord'] }, { bounds: ['T: Copy', 'T: Copy'] }))).toEqual([
      'weaker part-added bound',
      'note part-removed bound',
    ]);
  });

  it.each([
    { title: 'came', before: {}, after: { clauses: [ioClause] }, changes: ['weaker promise-changed io'] },
    {
      title: 'went',
      before: { clauses: [ioClause] },
      after: {},
      changes: ['added promise-changed io', 'unknown part-removed clause'],
    },
    {
      title: 'went from a function marked unconfined',
      before: { isUnconfined: true, clauses: [ioClause] },
      after: {},
      changes: ['added promise-changed io', 'unknown part-removed clause'],
    },
    {
      title: 'changed',
      before: { clauses: [ioClause] },
      after: { clauses: [otherIoClause] },
      changes: ['unknown part-changed clause'],
    },
  ])('tells that the clauses on IO $title', ({ before, after, changes }) =>
  {
    expect(listKinds(compareFields(before, after))).toEqual(changes);
  });

  it.each([
    {
      title: 'beside a promise that came to an unconfined function',
      before: { isUnconfined: true },
      after: { clauses: [ioDemand, buildSpecClause('always', 'io.log ≡ io.old', { name: 'io' })] },
      changes: ['added promise-changed io', 'weaker part-added clause'],
    },
    {
      title: 'that came to a function without a system call',
      before: {},
      after: { clauses: [ioDemand] },
      changes: ['weaker promise-changed io', 'weaker part-added clause'],
    },
    {
      title: 'that went with all IO',
      before: { clauses: [ioDemand] },
      after: {},
      changes: ['added promise-changed io', 'note part-removed clause'],
    },
  ])('shows a demand on IO $title', ({ before, after, changes }) =>
  {
    expect(listKinds(compareFields(before, after))).toEqual(changes);
  });

  it('shows a clause on IO that came to a function that stays unconfined', () =>
  {
    const before = { isUnconfined: true };

    expect(listKinds(compareFields(before, { ...before, clauses: [ioClause] }))).toEqual(['added part-added clause']);
  });

  it('compares the clauses only where both contracts read whole', () =>
  {
    const before = { isComplete: false, isTotal: true, clauses: [ioClause, buildSpecClause('requires', 'A')] };
    const changes = ['weaker promise-changed termination', 'unknown contract-unread'];

    expect(listKinds(compareFields(before, {}))).toEqual(changes);
    expect(listKinds(compareFields({ ...before, isComplete: true }, { isComplete: false }))).toEqual(changes);
    expect(listKinds(compareFields({ isComplete: false }, { isComplete: false }))).toEqual(['unknown contract-unread']);
  });

  it.each([
    { title: 'the texts say the same', after: {}, canStem: true },
    { title: 'the signature changed', after: { signature: 'pub fn f(a: u8)' }, canStem: false },
    { title: 'a clause changed', after: { clauses: [buildSpecClause('ensures', 'A')] }, canStem: false },
    // The clause is the text that shows the change.
    { title: 'a clause on IO came', after: { clauses: [ioClause] }, canStem: false },
  ])('says of a promise under two compilers whether it can stem from them where $title', ({ after, canStem }) =>
  {
    const changes = compareFields({ isPanicFree: true }, after, true);
    const promiseChanges = changes.filter((change) => change.detail.kind === 'promise-changed');

    expect(promiseChanges).not.toEqual([]);
    expect(changes.every((change) => change.canStemFromCompilers === canStem)).toBe(true);
  });

  it('shows a renamed parameter alone where nothing else changed', () =>
  {
    const buildFields = (name: string): SpecFunctionFields =>
    {
      return {
        signature: `pub fn f<${name}>(a: ${name}) -> ${name}`,
        generics: [{ kind: 'type', name: name }],
        bounds: [`${name}: core::cmp::Ord`],
        parameters: [buildParameter(name, name)],
        resultType: { written: name, resolved: name },
        clauses: [
          buildSpecClause('ensures', `sorted ${name} (${name}.now) × T₁`),
          buildSpecClause('ensures', `${name}-Ord.cmp a a ≡ equal`),
          buildSpecClause('spec', name),
        ],
      };
    };

    expect(compareFields(buildFields('T'), buildFields('U'), true)).toEqual([{
      tier: 'note',
      detail: { kind: 'generics-renamed', pathBefore: 'acme__shapes::f', renames: [{ before: 'T', after: 'U' }] },
      canStemFromCompilers: false,
    }]);
  });

  it('shows what else changed beside a renamed parameter', () =>
  {
    const before = { generics: [{ kind: 'type' as const, name: 'T' }], bounds: ['T: Ord'] };
    const after = { generics: [{ kind: 'type' as const, name: 'U' }], bounds: ['U: Ord', 'U: Copy'] };

    expect(listKinds(compareFields(before, after))).toEqual(['note generics-renamed', 'weaker part-added bound']);
  });

  it('knows nothing of what is new or gone in a function a trait declares, but a renaming', () =>
  {
    const before: SpecFunctionFields = {
      owner: traitOwner,
      generics: [{ kind: 'type', name: 'T' }],
      clauses: [buildSpecClause('requires', 'A')],
    };
    const after: SpecFunctionFields = {
      owner: traitOwner,
      generics: [{ kind: 'type', name: 'U' }],
      clauses: [buildSpecClause('ensures', 'B')],
      isPanicFree: true,
    };

    expect(listKinds(compareFields(before, after))).toEqual([
      'note generics-renamed',
      'unknown promise-changed termination',
      'unknown part-added clause',
      'unknown part-removed clause',
    ]);
    // What is weaker for a caller stays so.
    expect(listKinds(compareFields({ ...before, isTotal: true }, before))).toEqual([
      'weaker promise-changed termination',
    ]);
  });
});
