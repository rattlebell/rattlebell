import type { BuiltContractsDocument, ContractsDocument } from '@rattlebell/contract/contracts-document';
import type { ContractsOutcomeLoaded } from '@rattlebell/proof-system/proof-system';

import { buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { contractsDocumentSchema } from '@rattlebell/contract/contracts-document';
import { buildSpecContracts, buildSpecFunction } from '@rattlebell/contract/contracts-document.fixtures';

const specBuiltDocument = buildSpecContracts({
  name: 'acme__http',
  functions: [buildSpecFunction('acme__http::read')],
});

// What the proof system of a spec says that a crate offers, whichever crate it is.
export const specLoadedContracts: ContractsOutcomeLoaded = {
  kind: 'loaded',
  functions: specBuiltDocument.functions,
  types: specBuiltDocument.types,
};

// The document of these contracts with specCompiler, as a reader takes one, so each function has its empty findings.
export const buildSpecContractsDocument = (identity: { name: string; version: string; }): ContractsDocument =>
{
  return contractsDocumentSchema.parse({ ...specBuiltDocument, ...identity });
};

export const SPEC_PACKAGES_PATH = '/api/v1/packages/';

type SpecContractsVersion = {
  name: string;
  version: string;
  // The folder of the route; SPEC_PACKAGES_PATH where it is left out.
  packagesPath?: string;
};

export const buildSpecContractsRoute = (version: SpecContractsVersion): string =>
{
  return `GET ${version.packagesPath ?? SPEC_PACKAGES_PATH}${version.name}/versions/${version.version}/contracts`;
};

// null serves the answer of a registry that holds no document of the version.
export const serveSpecContracts = (
  version: SpecContractsVersion,
  document: BuiltContractsDocument | ContractsDocument | null,
): void =>
{
  const reading = document === null ? { state: 'none' } : { state: 'available', ...document };

  fakeRegistry.answerRoute(buildSpecContractsRoute(version), [buildJsonAnswer(200, reading)]);
};
