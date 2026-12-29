import { describe, expect, it } from 'vitest';

import type { JudgedChange, PartChange } from './contract-change.ts';
import type { ComparedPart } from './part-changes.ts';

import { compareParts } from './part-changes.ts';

type FieldPart = ComparedPart<'field'>;

// Its key leaves the blanks of the text out.
const buildPart = (name: string, written: string | null, resolved: string | null): FieldPart =>
{
  const buildText = (text: string | null): FieldPart['written'] =>
  {
    return text === null ? null : { text: text, key: text.replaceAll(' ', '') };
  };

  return { kind: 'field', name: name, written: buildText(written), resolved: buildText(resolved) };
};

const compareFields = (
  before: FieldPart[],
  after: FieldPart[],
  haveCompilersChanged = false,
): JudgedChange<PartChange<'field'>>[] =>
{
  return compareParts({
    before: before,
    after: after,
    pairKeys: [(field) => String(field.name)],
    tiers: { field: { added: 'added', removed: 'breaking' } },
    getChangedTier: () => 'weaker',
    haveCompilersChanged: haveCompilersChanged,
  });
};

const part = { kind: 'field', name: 'side' } as const;

describe('compareParts', () =>
{
  it('finds no change where both texts say the same', () =>
  {
    expect(compareFields([buildPart('side', 'a b', 'c')], [buildPart('side', 'ab', 'c')], true)).toEqual([]);
    expect(compareFields([buildPart('side', null, null)], [buildPart('side', null, null)], true)).toEqual([]);
  });

  it('judges a part that came, went, or changed by the tiers of its caller, what is gone last', () =>
  {
    const before = [buildPart('old', 'a', 'a'), buildPart('side', 'a', 'a')];
    const after = [buildPart('side', 'b', 'c'), buildPart('new', 'a', 'a')];

    expect(compareFields(before, after, true)).toEqual([
      {
        tier: 'weaker',
        detail: { kind: 'part-changed', part: part, reading: 'written', before: 'a', after: 'b' },
        canStemFromCompilers: false,
      },
      {
        tier: 'added',
        detail: { kind: 'part-added', part: { kind: 'field', name: 'new' }, after: 'a' },
        canStemFromCompilers: false,
      },
      {
        tier: 'breaking',
        detail: { kind: 'part-removed', part: { kind: 'field', name: 'old' }, before: 'a' },
        canStemFromCompilers: false,
      },
    ]);
  });

  it.each([true, false])('gives the resolved texts where they alone differ, under two compilers: %s', (haveChanged) =>
  {
    expect(compareFields([buildPart('side', 'a', 'u8')], [buildPart('side', 'a', 'u16')], haveChanged)).toEqual([{
      tier: 'unknown',
      detail: { kind: 'part-changed', part: part, reading: 'resolved', before: 'u8', after: 'u16' },
      canStemFromCompilers: haveChanged,
    }]);
  });

  it('knows nothing of a part under two compilers that the source does not show', () =>
  {
    const change = { kind: 'part-added', part: part, after: 'u8' };

    expect(compareFields([], [buildPart('side', null, 'u8')], true)).toEqual([
      { tier: 'unknown', detail: change, canStemFromCompilers: true },
    ]);
    expect(compareFields([], [buildPart('side', null, 'u8')], false)).toEqual([
      { tier: 'added', detail: change, canStemFromCompilers: false },
    ]);
  });

  it('gives no text of a part that is no more than its kind', () =>
  {
    expect(compareFields([buildPart('side', null, null)], [], true)).toEqual([
      { tier: 'breaking', detail: { kind: 'part-removed', part: part, before: null }, canStemFromCompilers: false },
    ]);
  });
});
