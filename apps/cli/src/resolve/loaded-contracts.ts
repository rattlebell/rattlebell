import type { ContractsDocument } from '@rattlebell/contract/contracts-document';

// Whose document it is: the one the registry serves, with what Rattle proved, or one this machine built from the
// sources, which has no finding because nobody was asked.
export type ContractsOrigin = 'registry' | 'built';

export type LoadedContracts = {
  origin: ContractsOrigin;
  document: ContractsDocument;
};
