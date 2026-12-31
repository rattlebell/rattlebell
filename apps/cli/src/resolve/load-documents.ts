import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';

import { collectResults } from '@rattlebell/contract/errors';

import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { AnsweredLockedVersion } from './locked-versions.ts';
import type { LoadDocument } from './resolve.ts';

// In the order of the names, or the first failure.
export const loadDocuments = async (
  loadDocument: LoadDocument,
  names: Iterable<PackageName>,
): Promise<BellResult<PackageDocument[]>> =>
{
  return collectResults(await Promise.all([...names].map((name) => loadDocument(name))));
};

// Each version with the document of its package, or why that did not load.
export const loadAnsweredLockedVersions = async (params: {
  loadDocument: LoadDocument;
  versions: LockedRegistryVersion[];
}): Promise<AnsweredLockedVersion[]> =>
{
  return Promise.all(
    params.versions.map(async (locked): Promise<AnsweredLockedVersion> =>
    {
      return { ...locked, document: await params.loadDocument(locked.name) };
    }),
  );
};
