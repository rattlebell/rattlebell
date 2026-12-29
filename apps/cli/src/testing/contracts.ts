import type { ContractsDocument } from '@rattlebell/contract/contracts-document';
import type { ContractsOutcomeLoaded } from '@rattlebell/proof-system/proof-system';

import { builtContractsDocumentSchema, contractsDocumentSchema } from '@rattlebell/contract/contracts-document';
import { specCompiler } from '@rattlebell/contract/package-document.fixtures';

const specBuiltDocument = builtContractsDocumentSchema.parse({
  formatVersion: 1,
  name: 'acme__http',
  version: '1.0.0',
  compiler: specCompiler,
  functions: [{
    path: 'acme__http::read',
    compilerPath: 'acme__http::read',
    name: 'read',
    owner: null,
    place: { path: 'src/lib.rt', line: 1, column: 1 },
    docComment: null,
    generics: [],
    signature: 'pub fn read()',
    bounds: [],
    parameters: [],
    resultType: { written: null, resolved: '()' },
    clauses: [],
    isComplete: true,
    isTotal: false,
    isPanicFree: false,
    isUnconfined: false,
    isAssumed: false,
  }],
  types: [],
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

export const buildSpecContractsRoute = (name: string, version: string): string =>
{
  return `GET /api/v1/packages/${name}/versions/${version}/contracts`;
};
