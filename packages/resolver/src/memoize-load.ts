import type { PackageName } from '@rattlebell/contract/names';

import { getOrBuildValue } from './get-or-build-value.ts';

// Each name loads once; a later call takes the answer of the first, a failure too.
export const memoizeLoad = <TLoaded>(
  load: (name: PackageName) => Promise<TLoaded>,
): (name: PackageName) => Promise<TLoaded> =>
{
  const loads = new Map<PackageName, Promise<TLoaded>>();

  return (name) =>
  {
    return getOrBuildValue(loads, name, () => load(name));
  };
};
