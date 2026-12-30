import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { memoizeLoad } from '@rattlebell/resolver/memoize-load';

import type { LoadDocument } from './resolve.ts';

export type IsVersionHidden = (name: PackageName, version: Version) => boolean;

// Loads each document as if the registry had never published the hidden versions, so whatever resolves with it cannot
// take one. It answers one object for each name, as the loader below it does.
export const hideVersions = (loadDocument: LoadDocument, isVersionHidden: IsVersionHidden): LoadDocument =>
{
  return memoizeLoad(async (name) =>
  {
    const document = await loadDocument(name);

    if (!document.success)
    {
      return document;
    }

    const versions = document.value.versions.filter(({ version }) => !isVersionHidden(name, version));

    return { success: true, value: { ...document.value, versions: versions } };
  });
};
