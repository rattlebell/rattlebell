import type { Result } from '@rattlebell/contract/errors';

// Walks over any graph of crates: the packages of a project, the internal crates of a package, or both.

export type CrateCycle<TName extends string> = {
  kind: 'cycle';
  // From one crate along those it uses back to that same crate.
  names: TName[];
};

// The crates at the start and all below them, each once and after every crate it uses. It asks for a used crate only when
// it reaches it, so the first fault on the way decides.
export const orderByUses = <TName extends string, TCrate extends { name: TName; }, TFault>(params: {
  startCrates: TCrate[];
  listUsedNames: (crate: TCrate) => TName[];
  findCrate: (name: TName, user: TCrate) => Result<TCrate, TFault>;
}): Result<TCrate[], TFault | CrateCycle<TName>> =>
{
  const orderedCrates = new Map<TName, TCrate>();
  const pathNames: TName[] = [];

  const visitCrate = (crate: TCrate): Result<null, TFault | CrateCycle<TName>> =>
  {
    if (orderedCrates.has(crate.name))
    {
      return { success: true, value: null };
    }

    const pathIndex = pathNames.indexOf(crate.name);

    if (pathIndex !== -1)
    {
      return { success: false, error: { kind: 'cycle', names: [...pathNames.slice(pathIndex), crate.name] } };
    }

    pathNames.push(crate.name);

    for (const usedName of params.listUsedNames(crate))
    {
      const usedCrate = params.findCrate(usedName, crate);
      const visit = usedCrate.success ? visitCrate(usedCrate.value) : usedCrate;

      if (!visit.success)
      {
        return visit;
      }
    }

    pathNames.pop();
    orderedCrates.set(crate.name, crate);

    return { success: true, value: null };
  };

  for (const crate of params.startCrates)
  {
    const visit = visitCrate(crate);

    if (!visit.success)
    {
      return visit;
    }
  }

  return { success: true, value: [...orderedCrates.values()] };
};

// The start names and every name the edges of getNextNames lead to from them, each with the name that reached it first,
// null for a start name. The walk goes breadth-first, so following a name back gives a shortest way to it.
export const collectReachableNames = <TName extends string>(params: {
  startNames: TName[];
  getNextNames: (name: TName) => TName[];
}): Map<TName, TName | null> =>
{
  const reachedFrom = new Map<TName, TName | null>(params.startNames.map((name) => [name, null]));

  // The iteration of a Map also visits the keys set during it, in the order they were set.
  for (const name of reachedFrom.keys())
  {
    for (const nextName of params.getNextNames(name))
    {
      if (!reachedFrom.has(nextName))
      {
        reachedFrom.set(nextName, name);
      }
    }
  }

  return reachedFrom;
};

// The crates of a package that one above it gets: the main crate, where it starts, and each internal one below that. In
// the order of the crates, which need not be that of their uses. A name that is none of them counts as no crate.
export const listReachedCrateNames = <TName extends string>(
  crates: { name: TName; dependencyNames: TName[]; }[],
  mainCrateName: TName,
): Set<TName> =>
{
  const dependencyNames = new Map(crates.map((crate) => [crate.name, crate.dependencyNames]));
  const reachedNames = collectReachableNames({
    startNames: [mainCrateName],
    getNextNames: (name) => dependencyNames.get(name) ?? [],
  });

  return new Set(crates.map((crate) => crate.name).filter((name) => reachedNames.has(name)));
};

// The names of every crate below each crate, and its own as the last one. Each crate stands after those it depends on; a
// name that is none of them, such as one of a crate left out, counts as no crate.
export const buildCrateClosures = <TName extends string>(
  crates: { name: TName; dependencyNames: TName[]; }[],
): Map<TName, Set<TName>> =>
{
  const closures = new Map<TName, Set<TName>>();

  for (const crate of crates)
  {
    const namesBelow = crate.dependencyNames.flatMap((name) => [...closures.get(name) ?? []]);

    closures.set(crate.name, new Set([...namesBelow, crate.name]));
  }

  return closures;
};
