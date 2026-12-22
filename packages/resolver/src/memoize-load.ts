import type { PackageName } from '@rattlebell/contract/names';

// Each name loads once; a later call takes the answer of the first, a failure too.
export const memoizeLoad = <TLoaded>(
  load: (name: PackageName) => Promise<TLoaded>,
): (name: PackageName) => Promise<TLoaded> =>
{
  const loads = new Map<PackageName, Promise<TLoaded>>();

  return (name) =>
  {
    const started = loads.get(name);

    if (started !== undefined)
    {
      return started;
    }

    const loading = load(name);

    loads.set(name, loading);

    return loading;
  };
};
