import type { CheckIdentity } from '@rattlebell/contract/checks';
import type { BuiltContractsDocument } from '@rattlebell/contract/contracts-document';
import type { Result } from '@rattlebell/contract/errors';

import type { ContractsOutcomeLoaded } from './proof-system.ts';

import { getJsonByteCount } from '@rattlebell/contract/json-text';
import { BUILT_CONTRACTS_DOCUMENT_MAX_BYTES } from '@rattlebell/contract/limits';

// The document would pass BUILT_CONTRACTS_DOCUMENT_MAX_BYTES. No shorter one stands for it, since a reader would take a
// function it lacks for one the package does not offer.
type ContractsDocumentTooLarge = {
  sizeBytes: number;
};

// Of any size, for a reader on the machine that listed the contracts: the bound is one of the registry.
export const assembleContractsDocument = (
  identity: CheckIdentity,
  contracts: ContractsOutcomeLoaded,
): BuiltContractsDocument =>
{
  return {
    formatVersion: 1,
    name: identity.name,
    version: identity.version,
    compiler: identity.compiler,
    functions: contracts.functions,
    types: contracts.types,
  };
};

export const buildContractsDocument = (
  identity: CheckIdentity,
  contracts: ContractsOutcomeLoaded,
): Result<BuiltContractsDocument, ContractsDocumentTooLarge> =>
{
  const document = assembleContractsDocument(identity, contracts);
  const sizeBytes = getJsonByteCount(document);

  return sizeBytes > BUILT_CONTRACTS_DOCUMENT_MAX_BYTES
    ? { success: false, error: { sizeBytes: sizeBytes } }
    : { success: true, value: document };
};
