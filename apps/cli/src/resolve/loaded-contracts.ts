import type { ContractsDocument } from '@rattlebell/contract/contracts-document';

// Whose document it is: the one the registry serves, with what Rattle proved, or one this machine built from the source
// of a published version or through the project at hand. A built one has no finding, because nobody was asked.
export type ContractsOrigin = 'registry' | 'version-build' | 'project-build';

export type LoadedContracts = {
  origin: ContractsOrigin;
  document: ContractsDocument;
};
