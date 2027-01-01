import type { CapabilityReading } from '@rattlebell/contract/capabilities';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import { collectReachableNames } from '@rattlebell/proof-system/crate/graph';

// What the compiler read of each package asked for, or why it read nothing.
export type PackageReadings = Map<PackageName, BellResult<CapabilityReading>>;

// Which packages are asked for, what stands below each, and what is settled.
export type PackageReads = {
  names: PackageName[];
  // Every package below each one asked for, itself left out.
  namesBelow: Map<PackageName, Set<PackageName>>;
  settled: PackageReadings;
};

export const startPackageReads = (params: {
  names: PackageName[];
  // The direct ones of each package of the graph.
  dependencyNames: Map<PackageName, PackageName[]>;
}): PackageReads =>
{
  // Not by listCratesFrom, since a lockfile can hold a cycle or lack a package, and no built project does.
  const listNamesBelow = (name: PackageName): Set<PackageName> =>
  {
    const reachedNames = collectReachableNames({
      startNames: [name],
      getNextNames: (reachedName) => params.dependencyNames.get(reachedName) ?? [],
    });

    return new Set([...reachedNames.keys()].filter((reachedName) => reachedName !== name));
  };

  return {
    names: params.names,
    namesBelow: new Map(params.names.map((name) => [name, listNamesBelow(name)])),
    settled: new Map(),
  };
};

export const listOpenNames = (reads: PackageReads): PackageName[] =>
{
  return reads.names.filter((name) => !reads.settled.has(name));
};

const getNamesBelow = (reads: PackageReads, name: PackageName): Set<PackageName> =>
{
  return reads.namesBelow.get(name) ?? new Set();
};

// The open one with the most packages below it, so no other open one stands above it, but for one of a cycle with it;
// null once each is settled.
export const findNextRoot = (reads: PackageReads): PackageName | null =>
{
  const [root] = listOpenNames(reads).toSorted((left, right) =>
  {
    return getNamesBelow(reads, right).size - getNamesBelow(reads, left).size;
  });

  return root ?? null;
};

// Settles the open packages the function gives a result for, and no other one.
const settleOpen = (
  reads: PackageReads,
  findResult: (name: PackageName) => BellResult<CapabilityReading> | null,
): PackageReads =>
{
  const settled = new Map(reads.settled);

  for (const name of listOpenNames(reads))
  {
    const result = findResult(name);

    if (result !== null)
    {
      settled.set(name, result);
    }
  }

  return { ...reads, settled: settled };
};

export const settleRead = (reads: PackageReads, readings: Map<PackageName, CapabilityReading>): PackageReads =>
{
  return settleOpen(reads, (name) =>
  {
    const reading = readings.get(name);

    return reading === undefined ? null : { success: true, value: reading };
  });
};

// The named packages, and every open one that stands above one of them.
export const settleFaulty = (reads: PackageReads, names: PackageName[], error: BellError): PackageReads =>
{
  return settleOpen(reads, (name) =>
  {
    const namesBelow = getNamesBelow(reads, name);

    return names.some((faultyName) => faultyName === name || namesBelow.has(faultyName))
      ? { success: false, error: error }
      : null;
  });
};

export const settleEveryOpen = (reads: PackageReads, error: BellError): PackageReads =>
{
  return settleOpen(reads, () => ({ success: false, error: error }));
};
