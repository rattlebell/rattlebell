import type { ContractsDocument } from '@rattlebell/contract/contracts-document';
import type { Result } from '@rattlebell/contract/errors';

type UnmatchedPath = {
  // Of a function, a type, or a module of the document; null where none is close.
  closestPath: string | null;
};

// The document with what the path names and everything below it alone.
export const narrowDocument = (document: ContractsDocument, path: string): Result<ContractsDocument, UnmatchedPath> =>
{
  throw new Error(`Nothing narrows ${document.name} to ${path} yet.`);
};
