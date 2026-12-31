import type { OfferedField, OfferedVariant } from '@rattlebell/contract/contracts-document';

import { describe, expect, it } from 'vitest';

import { variantSchema } from '@rattlebell/contract/contracts-document';
import { buildSpecClause, buildSpecField, buildSpecFunction } from '@rattlebell/contract/contracts-document.fixtures';
import { foundClauseSchema } from '@rattlebell/contract/routes/search';

import {
  formatClauseKeyword,
  formatClauseName,
  formatFieldType,
  formatGenerics,
  formatVariant,
  isTuple,
} from './contract-text.ts';

const parseVariant = (fields: ReturnType<typeof buildSpecField>[]): OfferedVariant =>
{
  return variantSchema.parse({ name: 'Paint', fields: fields });
};

const getResolvedType = (field: OfferedField): string =>
{
  return field.type.resolved;
};

describe('formatGenerics', () =>
{
  it('writes them as the source does', () =>
  {
    const { generics } = buildSpecFunction('acme__shapes::f', {
      generics: [{ kind: 'type', name: 'T' }, { kind: 'const', name: 'N', type: 'usize' }],
    });

    expect(formatGenerics(generics)).toBe('<T, const N: usize>');
    expect(formatGenerics([])).toBe('');
  });
});

describe('the start of a clause', () =>
{
  const { clauses } = buildSpecFunction('acme__shapes::f', {
    clauses: [
      buildSpecClause('ensures', '⊤'),
      buildSpecClause('ensures', '⊤', { name: 'positive' }),
      buildSpecClause('ensures', '⊤', { isAboutRawMemory: true }),
      buildSpecClause('ensures', '⊤', { name: 'positive', isAboutRawMemory: true }),
    ],
  });

  it('is its keyword, with a mark for one on raw memory', () =>
  {
    expect(clauses.map(formatClauseKeyword)).toEqual(['ensures', 'ensures', 'ensures*', 'ensures*']);
  });

  it('has the name behind the keyword where the clause has one', () =>
  {
    expect(clauses.map(formatClauseName)).toEqual(['ensures', 'ensures positive', 'ensures*', 'ensures* positive']);
  });

  it('has no mark for a clause that says nothing of raw memory', () =>
  {
    const clause = foundClauseSchema.parse({ keyword: 'ensures', name: 'positive', text: '⊤' });

    expect(formatClauseKeyword(clause)).toBe('ensures');
    expect(formatClauseName(clause)).toBe('ensures positive');
  });
});

describe('isTuple', () =>
{
  it.each([
    { names: [], expected: false },
    { names: ['0', '1'], expected: true },
    { names: ['first'], expected: false },
    { names: ['0', 'x1'], expected: false },
  ])('answers $expected for the fields $names', ({ names, expected }) =>
  {
    expect(isTuple(parseVariant(names.map((name) => buildSpecField(name, 'u32'))).fields)).toBe(expected);
  });
});

describe('formatFieldType', () =>
{
  it('takes the written type, and the resolved one where the source writes none', () =>
  {
    const { fields } = parseVariant([
      buildSpecField('0', 'Side', 'u32'),
      { name: '1', type: { written: null, resolved: 'bool' } },
    ]);

    expect(fields.map(formatFieldType)).toEqual(['Side', 'bool']);
  });
});

describe('formatVariant', () =>
{
  it.each([
    { title: 'without a field', fields: [], written: 'Paint', resolved: 'Paint' },
    {
      title: 'of a tuple',
      fields: [buildSpecField('0', 'Side', 'u32'), buildSpecField('1', 'bool')],
      written: 'Paint(Side, bool)',
      resolved: 'Paint(u32, bool)',
    },
    {
      title: 'with named fields',
      fields: [buildSpecField('first', 'Side', 'u32'), buildSpecField('second', 'bool')],
      written: 'Paint { first: Side, second: bool }',
      resolved: 'Paint { first: u32, second: bool }',
    },
  ])('writes a variant $title with the types the caller picks', (testCase) =>
  {
    const variant = parseVariant(testCase.fields);

    expect(formatVariant(variant, formatFieldType)).toBe(testCase.written);
    expect(formatVariant(variant, getResolvedType)).toBe(testCase.resolved);
  });
});
