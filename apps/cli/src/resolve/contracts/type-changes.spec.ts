import type { OfferedType } from '@rattlebell/contract/contracts-document';

import { describe, expect, it } from 'vitest';

import { buildSpecEnum, buildSpecField, buildSpecStruct } from './contracts.fixtures.ts';
import { compareTypes } from './type-changes.ts';

// Each as `tier: part name before ⇒ after`.
const listChanges = (before: OfferedType, after: OfferedType): string[] =>
{
  return compareTypes({ before: before, after: after, haveCompilersChanged: false }).map(({ tier, detail }) =>
  {
    switch (detail.kind)
    {
      case 'part-added':
        return `${tier}: ${detail.part.kind} ${detail.part.name} + ${detail.after}`;
      case 'part-removed':
        return `${tier}: ${detail.part.kind} ${detail.part.name} - ${detail.before}`;
      case 'part-changed':
        return `${tier}: ${detail.part.kind} ${detail.part.name} ${detail.before} ⇒ ${detail.after}`;
      case 'generics-renamed':
        return `${tier}: ${detail.renames.map((rename) => `${rename.before} ⇒ ${rename.after}`).join()}`;
      case 'added':
      case 'removed':
        return `${tier}: ${detail.kind}`;
    }
  });
};

const side = buildSpecField('side', 'u8');
const depth = buildSpecField('depth', 'u8');
const small = { name: 'small', text: 'side ≤ 9' };
const plain = { name: 'Plain', fields: [] };

describe('compareTypes', () =>
{
  it.each([
    {
      title: 'another form, which says of each field that it is gone',
      before: buildSpecStruct({ fields: [side] }),
      after: buildSpecEnum({ variants: [plain] }),
      changes: ['breaking: form null struct ⇒ enum'],
    },
    {
      title: 'a public field that is gone',
      before: buildSpecStruct({ fields: [side] }),
      after: buildSpecStruct(),
      changes: ['breaking: field side - u8'],
    },
    {
      title: 'a field that came to a type a caller can build',
      before: buildSpecStruct({ fields: [side] }),
      after: buildSpecStruct({ fields: [side, depth] }),
      changes: ['unknown: field depth + u8'],
    },
    {
      title: 'a field that came to a type a caller cannot build',
      before: buildSpecStruct({ hasPrivateFields: true }),
      after: buildSpecStruct({ hasPrivateFields: true, fields: [side] }),
      changes: ['added: field side + u8'],
    },
    {
      title: 'a private field that became public',
      before: buildSpecStruct({ hasPrivateFields: true }),
      after: buildSpecStruct({ fields: [side] }),
      changes: ['added: field side + u8', 'note: private-fields null - null'],
    },
    {
      title: 'the first private field',
      before: buildSpecStruct(),
      after: buildSpecStruct({ hasPrivateFields: true }),
      changes: ['unknown: private-fields null + null'],
    },
    {
      title: 'another type of a field',
      before: buildSpecStruct({ fields: [side] }),
      after: buildSpecStruct({ fields: [buildSpecField('side', 'u16')] }),
      changes: ['unknown: field side u8 ⇒ u16'],
    },
    {
      title: 'another type behind the same name',
      before: buildSpecStruct({ fields: [buildSpecField('side', 'Side', 'u8')] }),
      after: buildSpecStruct({ fields: [buildSpecField('side', 'Side', 'u16')] }),
      changes: ['unknown: field side u8 ⇒ u16'],
    },
    {
      title: 'a variant that is gone and one that came',
      before: buildSpecEnum({ variants: [plain] }),
      after: buildSpecEnum({ variants: [{ name: 'Striped', fields: [buildSpecField('0', 'u8')] }] }),
      changes: ['unknown: variant Striped + Striped(u8)', 'breaking: variant Plain - Plain'],
    },
    {
      title: 'a variant with other fields',
      before: buildSpecEnum({ variants: [plain] }),
      after: buildSpecEnum({ variants: [{ name: 'Plain', fields: [side, depth] }] }),
      changes: ['unknown: variant Plain Plain ⇒ Plain { side: u8, depth: u8 }'],
    },
    {
      title: 'an invariant that is gone',
      before: buildSpecStruct({ ghostFields: [small] }),
      after: buildSpecStruct(),
      changes: ['weaker: invariant small - side ≤ 9'],
    },
    {
      title: 'an invariant that came to a type a caller can build',
      before: buildSpecStruct(),
      after: buildSpecStruct({ ghostFields: [small] }),
      changes: ['unknown: invariant small + side ≤ 9'],
    },
    {
      title: 'an invariant that came to an enum, which a caller can always build',
      before: buildSpecEnum(),
      after: buildSpecEnum({ ghostFields: [small] }),
      changes: ['unknown: invariant small + side ≤ 9'],
    },
    {
      title: 'an invariant that came to a type a caller cannot build',
      before: buildSpecStruct({ hasPrivateFields: true }),
      after: buildSpecStruct({ hasPrivateFields: true, ghostFields: [small] }),
      changes: ['added: invariant small + side ≤ 9'],
    },
    {
      title: 'another text of an invariant',
      before: buildSpecStruct({ ghostFields: [small] }),
      after: buildSpecStruct({ ghostFields: [{ name: 'small', text: 'side ≤ 8' }] }),
      changes: ['unknown: invariant small side ≤ 9 ⇒ side ≤ 8'],
    },
    {
      title: 'a model that came, and one whose parts changed places',
      before: buildSpecStruct({ model: 'ℕ × Bool' }),
      after: buildSpecStruct({ model: 'Bool × ℕ' }),
      changes: ['unknown: model null ℕ × Bool ⇒ Bool × ℕ'],
    },
    {
      title: 'a model that is gone',
      before: buildSpecStruct({ model: 'ℕ' }),
      after: buildSpecStruct(),
      changes: ['unknown: model null - ℕ'],
    },
    {
      title: 'one more parameter',
      before: buildSpecStruct({ generics: [{ kind: 'type', name: 'T' }] }),
      after: buildSpecStruct({ generics: [{ kind: 'type', name: 'T' }, { kind: 'const', name: 'N', type: 'u8' }] }),
      changes: ['unknown: generics null <T> ⇒ <T, const N: u8>'],
    },
  ])('judges $title', ({ before, after, changes }) =>
  {
    expect(listChanges(before, after)).toEqual(changes);
  });

  it('finds no change in the order of fields, variants, and claims, nor in a layout or a comment', () =>
  {
    const before = [
      buildSpecStruct({
        fields: [side, buildSpecField('cells', '[u8; 2]')],
        ghostFields: [{ name: 'both', text: 'A × B' }],
        model: 'List ℕ',
      }),
      buildSpecEnum({ variants: [plain, { name: 'Mixed', fields: [side, depth] }] }),
    ];
    const after = [
      buildSpecStruct({
        fields: [buildSpecField('cells', '[u8;2]', '[u8; 2]'), side],
        ghostFields: [{ name: 'both', text: 'B × A -- both' }],
        model: 'List  ℕ {- the sides -}',
        docComment: 'It is new.',
      }),
      buildSpecEnum({ variants: [{ name: 'Mixed', fields: [depth, side] }, plain] }),
    ];

    expect(before.map((type, i) => listChanges(type, after[i] ?? type))).toEqual([[], []]);
  });

  it('shows a renamed parameter alone where nothing else changed', () =>
  {
    const buildGrid = (type: string, width: string): OfferedType =>
    {
      return buildSpecStruct({
        generics: [{ kind: 'type', name: type }, { kind: 'const', name: width, type: 'usize' }],
        fields: [buildSpecField('cells', `[${type}; ${width}]`)],
        ghostFields: [{ name: 'wide', text: `1 ≤ ${width}` }],
        model: `Vec ${type} ${width}`,
      });
    };

    expect(listChanges(buildGrid('T', 'WIDTH'), buildGrid('T', 'N'))).toEqual(['note: WIDTH ⇒ N']);
    // Two parameters that changed their names with each other.
    expect(listChanges(buildGrid('T', 'N'), buildGrid('N', 'T'))).toEqual(['note: T ⇒ N,N ⇒ T']);
  });
});
