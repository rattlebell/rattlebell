import type { CheckIdentity } from '@rattlebell/contract/checks';

import type { ContractsOutcomeLoaded } from './proof-system.ts';

import { buildSpecFoundationCompiler } from '@rattlebell/contract/compilers.fixtures';
import { foreignLineSchema, foreignTextSchema } from '@rattlebell/contract/foreign-text';
import { getJsonByteCount } from '@rattlebell/contract/json-text';
import { BUILT_CONTRACTS_DOCUMENT_MAX_BYTES } from '@rattlebell/contract/limits';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { assembleContractsDocument, buildContractsDocument } from './contracts-document.ts';

const identity: CheckIdentity = {
  name: packageNameSchema.parse('acme__shapes'),
  version: versionSchema.parse('1.2.0'),
  compiler: buildSpecFoundationCompiler(),
};

const buildContracts = (docComment: string): ContractsOutcomeLoaded =>
{
  return {
    kind: 'loaded',
    functions: [],
    types: [{
      kind: 'struct',
      path: foreignLineSchema.parse('acme__shapes::Square'),
      place: { path: foreignLineSchema.parse('src/lib.rt'), line: 1, column: 1 },
      docComment: foreignTextSchema.parse(docComment),
      generics: [],
      ghostFields: [],
      model: null,
      fields: [],
      hasPrivateFields: true,
    }],
  };
};

const buildDocument = (contracts: ContractsOutcomeLoaded): Record<string, unknown> =>
{
  return { formatVersion: 1, ...identity, functions: contracts.functions, types: contracts.types };
};

// The document of the answer takes this many bytes.
const buildContractsOfSize = (sizeBytes: number): ContractsOutcomeLoaded =>
{
  const emptySizeBytes = getJsonByteCount(buildDocument(buildContracts('')));

  return buildContracts('a'.repeat(sizeBytes - emptySizeBytes));
};

describe('assembleContractsDocument', () =>
{
  it('answers a document above the bound of the registry', () =>
  {
    const contracts = buildContractsOfSize(BUILT_CONTRACTS_DOCUMENT_MAX_BYTES + 1);

    expect(assembleContractsDocument(identity, contracts)).toEqual(buildDocument(contracts));
  });
});

describe('buildContractsDocument', () =>
{
  it('puts the identity of the version beside what it offers', () =>
  {
    const contracts = buildContracts('A square.');

    expect(buildContractsDocument(identity, contracts)).toEqual({ success: true, value: buildDocument(contracts) });
  });

  it('builds a document at the bound', () =>
  {
    const contracts = buildContractsOfSize(BUILT_CONTRACTS_DOCUMENT_MAX_BYTES);

    expect(buildContractsDocument(identity, contracts).success).toBe(true);
  });

  it('refuses a document one byte above the bound, and names its size', () =>
  {
    const contracts = buildContractsOfSize(BUILT_CONTRACTS_DOCUMENT_MAX_BYTES + 1);

    expect(buildContractsDocument(identity, contracts)).toEqual({
      success: false,
      error: { sizeBytes: BUILT_CONTRACTS_DOCUMENT_MAX_BYTES + 1 },
    });
  });
});
