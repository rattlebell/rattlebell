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

export const buildSpecContractsRoute = (
  name: string,
  version: string,
  packagesPath: string = SPEC_PACKAGES_PATH,
): string =>
{
  return `GET ${packagesPath}${name}/versions/${version}/contracts`;
};

// null serves the answer of a registry that holds no document of the version.
export const serveSpecContracts = (
  identity: { name: string; version: string; },
  document: BuiltContractsDocument | ContractsDocument | null,
  packagesPath: string = SPEC_PACKAGES_PATH,
): void =>
{
  const reading = document === null ? { state: 'none' } : { state: 'available', ...document };
  const route = buildSpecContractsRoute(identity.name, identity.version, packagesPath);

  fakeRegistry.answerRoute(route, [buildJsonAnswer(200, reading)]);
};
