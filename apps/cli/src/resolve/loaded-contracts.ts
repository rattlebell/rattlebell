import type { ContractsDocument } from '@rattlebell/contract/contracts-document';

// Whose document it is: the one the registry serves, with what Rattle proved, or one this machine built from the source
// of a published version or through the project at hand. A built one has no finding, because nobody was asked.
export type ContractsOrigin = 'registry' | 'version-build' | 'project-build';

export type LoadedContracts = {
  origin: ContractsOrigin;
  document: ContractsDocument;
};

// offline: nobody was asked. pending: the registry has yet to make the document. none: it made none for the version.
// not-found: it does not know the version, or serves no contracts at all.
export type UnservedContractsCause = 'offline' | 'pending' | 'none' | 'not-found';

export type ServedContractsServed = {
  kind: 'served';
  contracts: LoadedContracts;
};

type ServedContractsNotServed = {
  kind: 'not-served';
  cause: UnservedContractsCause;
};

// What the registry says to a question for the contracts of one version.
export type ServedContracts = ServedContractsServed | ServedContractsNotServed;
