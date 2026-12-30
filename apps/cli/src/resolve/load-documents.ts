import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';

import { collectResults } from '@rattlebell/contract/errors';

import type { LoadDocument } from './resolve.ts';

// In the order of the names, or the first failure.
export const loadDocuments = async (
  loadDocument: LoadDocument,
  names: Iterable<PackageName>,
): Promise<BellResult<PackageDocument[]>> =>
{
  return collectResults(await Promise.all([...names].map((name) => loadDocument(name))));
};
