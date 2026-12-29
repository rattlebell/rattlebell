import { describe, expect, it } from 'vitest';

import { buildSpecFoundationCompiler } from './compilers.fixtures.ts';
import {
  builtContractsDocumentSchema,
  contractsDocumentReadingSchema,
  contractsDocumentSchema,
} from './contracts-document.ts';
import { getJsonByteCount } from './json-text.ts';
import { BUILT_CONTRACTS_DOCUMENT_MAX_BYTES, CONTRACTS_DOCUMENT_MAX_BYTES } from './limits.ts';
import { scoredDimensions } from './package-scores.ts';

const place = { path: 'src/lib.rt', line: 4, column: 1 };

const insertFunction = {
  path: 'acme__sets::set::Set<T>::insert',
  compilerPath: 'acme__sets::set::impl-Set-T::insert',
  name: 'insert',
  owner: { kind: 'impl', type: 'acme__sets::set::Set<T>', trait: null },
  place: place,
  docComment: 'Takes the value in.\n\nReturns whether it was new.',
  signature: 'pub fn insert(&mut self, value: T) -> bool',
  generics: [{ kind: 'type', name: 'T' }, { kind: 'const', name: 'N', type: 'usize' }],
  bounds: ['T: core::cmp::Ord'],
  parameters: [
    { name: 'self', passing: 'mutable', type: { written: null, resolved: '&mut acme__sets::set::Set<T>' } },
    { name: 'value', passing: 'value', type: { written: 'T', resolved: 'T' } },
  ],
  resultType: { written: 'bool', resolved: 'bool' },
  clauses: [
    { keyword: 'ensures', name: 'holds', text: 'value ∈ self.new', isAboutRawMemory: false, place: place },
    { keyword: 'requires', name: null, text: 'self.old.len < N', isAboutRawMemory: false, place: null },
  ],
  isComplete: true,
  isTotal: true,
  isPanicFree: true,
  isUnconfined: false,
  isAssumed: false,
};

const setType = {
  path: 'acme__sets::set::Set',
  place: place,
  docComment: null,
  generics: [{ kind: 'type', name: 'T' }],
  ghostFields: [{ name: 'sorted', text: 'specs.is_sorted values' }],
  model: 'specs.FiniteSet T',
  kind: 'struct',
  fields: [{ name: 'values', type: { written: 'Vec<T>', resolved: 'alloc::vec::Vec<T>' } }],
  hasPrivateFields: true,
};

const errorType = {
  path: 'acme__sets::Error',
  place: place,
  docComment: 'Why a set took no value.',
  generics: [],
  ghostFields: [],
  model: null,
  kind: 'enum',
  variants: [
    { name: 'Full', fields: [] },
    { name: 'TooLong', fields: [{ name: '0', type: { written: 'usize', resolved: 'usize' } }] },
  ],
};

const builtDocument = {
  formatVersion: 1,
  name: 'acme__sets',
  version: '1.2.0',
  compiler: buildSpecFoundationCompiler(),
  functions: [insertFunction],
  types: [setType, errorType],
};

const findings = [
  { claim: 'never-panics', state: 'proved' },
  { claim: 'every-input', state: 'refuted', counterexample: { values: [{ name: 'value', value: '255' }] } },
  { claim: 'no-io', state: 'refuted', counterexample: null },
];

const publishedDocument = { ...builtDocument, functions: [{ ...insertFunction, findings: findings }] };

describe('builtContractsDocumentSchema', () =>
{
  it('keeps a document as it is', () =>
  {
    expect(builtContractsDocumentSchema.parse(builtDocument)).toEqual(builtDocument);
  });

  it('takes a variadic parameter, which has no type', () =>
  {
    const variadicFunction = { ...insertFunction, parameters: [{ name: null, passing: 'variadic', type: null }] };
    const document = { ...builtDocument, functions: [variadicFunction] };

    expect(builtContractsDocumentSchema.parse(document)).toEqual(document);
  });

  it('refuses a finding, which the registry alone states', () =>
  {
    expect(builtContractsDocumentSchema.safeParse(publishedDocument).error?.issues).toMatchObject([
      { code: 'unrecognized_keys', keys: ['findings'], path: ['functions', 0] },
    ]);
  });

  it.each([
    { case: 'another version of the format', fields: { formatVersion: 2 } },
    { case: 'a type of an unknown kind', fields: { types: [{ ...setType, kind: 'union' }] } },
    {
      case: 'an owner of an unknown kind',
      fields: { functions: [{ ...insertFunction, owner: { kind: 'module', name: 'set' } }] },
    },
  ])('refuses $case', (testCase) =>
  {
    expect(builtContractsDocumentSchema.safeParse({ ...builtDocument, ...testCase.fields }).success).toBe(false);
  });
});

describe('contractsDocumentSchema', () =>
{
  it('keeps the findings of the registry', () =>
  {
    expect(contractsDocumentSchema.parse(publishedDocument)).toEqual(publishedDocument);
  });

  it('reads a built document, whose functions have no finding', () =>
  {
    expect(contractsDocumentSchema.parse(builtDocument)).toEqual({
      ...builtDocument,
      functions: [{ ...insertFunction, findings: [] }],
    });
  });

  it('drops what a newer registry says and it does not know', () =>
  {
    const newerDocument = {
      ...publishedDocument,
      downloads: 12,
      functions: [{
        ...insertFunction,
        findings: [
          { claim: 'never-sleeps', state: 'proved' },
          { claim: 'terminates', state: 'assumed' },
          ...findings,
        ],
      }],
      types: [{ path: 'acme__sets::Bits', kind: 'union' }, setType, errorType],
    };

    expect(contractsDocumentSchema.parse(newerDocument)).toEqual(publishedDocument);
  });
});

describe('contractsDocumentReadingSchema', () =>
{
  const availableReading = { state: 'available', ...publishedDocument };

  it.each([availableReading, { state: 'pending' }, { state: 'none' }])(
    'reads a version whose document is $state',
    (reading) =>
    {
      expect(contractsDocumentReadingSchema.parse(reading)).toEqual(reading);
    },
  );

  it('answers a document that contractsDocumentSchema reads', () =>
  {
    expect(contractsDocumentSchema.parse(availableReading)).toEqual(publishedDocument);
  });

  it.each([{ state: 'refused' }, { state: 'available' }, publishedDocument])(
    'refuses %j, which has an unknown state, no document, or no state',
    (answer) =>
    {
      expect(contractsDocumentReadingSchema.safeParse(answer).success).toBe(false);
    },
  );
});

it.each([
  { name: 'builtContractsDocumentSchema', schema: builtContractsDocumentSchema },
  { name: 'contractsDocumentSchema', schema: contractsDocumentSchema },
])('$name cleans each line and each text, the path of a place and of the compiler among them', (testCase) =>
{
  const document = testCase.schema.parse({
    ...builtDocument,
    functions: [{
      ...insertFunction,
      compilerPath: 'acme__sets::insert\nInstalled',
      docComment: 'Two\nlines\u001B',
      place: { ...place, path: 'src/\u202Etr.lib' },
    }],
  });

  expect(document.functions[0]).toMatchObject({
    compilerPath: 'acme__sets::insert Installed',
    docComment: 'Two\nlines\uFFFD',
    place: { path: 'src/\uFFFDtr.lib' },
  });
});

it('has room in the answer of the registry for its state and every claim of every function of a built document', () =>
{
  // The shortest function the schema takes, and the longest findings of it without a counterexample.
  const smallestFunction = {
    path: '',
    compilerPath: '',
    name: '',
    owner: null,
    place: { path: '', line: 1, column: 1 },
    docComment: null,
    signature: '',
    generics: [],
    bounds: [],
    parameters: [],
    resultType: { written: null, resolved: '' },
    clauses: [],
    isComplete: true,
    isTotal: true,
    isPanicFree: true,
    isUnconfined: true,
    isAssumed: true,
  };
  const filledFunction = {
    ...smallestFunction,
    findings: scoredDimensions.map((claim) => ({ claim: claim, state: 'refuted', counterexample: null })),
  };

  expect(builtContractsDocumentSchema.parse({ ...builtDocument, functions: [smallestFunction] }).functions)
    .toEqual([smallestFunction]);
  expect(contractsDocumentSchema.parse({ ...builtDocument, functions: [filledFunction] }).functions)
    .toEqual([filledFunction]);

  const functionCount = Math.floor(BUILT_CONTRACTS_DOCUMENT_MAX_BYTES / getJsonByteCount(smallestFunction));
  const findingsBytes = getJsonByteCount(filledFunction) - getJsonByteCount(smallestFunction);
  const stateBytes = getJsonByteCount({ state: 'available' });

  expect(BUILT_CONTRACTS_DOCUMENT_MAX_BYTES + functionCount * findingsBytes + stateBytes)
    .toBeLessThan(CONTRACTS_DOCUMENT_MAX_BYTES);
});
