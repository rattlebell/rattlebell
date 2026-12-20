import type { BellResult } from '@rattlebell/contract/errors';
import type { IndexDocument } from '@rattlebell/contract/index-document';
import type { PackageName } from '@rattlebell/contract/names';

import type { LoadDocument } from './resolve.ts';

// Each name loads once; a later call takes the answer of the first, a failure too. It stands outside resolve.ts, so
// a spec that replaces the resolver keeps the memo an install shares with it.
export const memoizeLoadDocument = (loadDocument: LoadDocument): LoadDocument =>
{
  const loads = new Map<PackageName, Promise<BellResult<IndexDocument>>>();

  return (name) =>
  {
    const started = loads.get(name);

    if (started !== undefined)
    {
      return started;
    }

    const load = loadDocument(name);

    loads.set(name, load);

    return load;
  };
};
