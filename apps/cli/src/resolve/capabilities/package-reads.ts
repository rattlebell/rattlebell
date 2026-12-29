import type { CapabilityReading } from '@rattlebell/contract/capabilities';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

// What the compiler read of each package asked for, or why it read nothing.
export type PackageReadings = Map<PackageName, BellResult<CapabilityReading>>;

// Which packages are asked for, what stands below each, and what is settled.
export type PackageReads = {
  names: PackageName[];
  // Every package below each one asked for, itself left out.
  namesBelow: Map<PackageName, Set<PackageName>>;
  settled: PackageReadings;
};

export const startPackageReads = (_params: {
  names: PackageName[];
  // The direct ones of each package of the graph.
  dependencyNames: Map<PackageName, PackageName[]>;
}): PackageReads =>
{
  throw new Error('Not built yet.');
};

// The open one with the most packages below it, so no other open one stands above it; null once each is settled.
export const findNextRoot = (_reads: PackageReads): PackageName | null =>
{
  throw new Error('Not built yet.');
};

export const settleRead = (_reads: PackageReads, _readings: Map<PackageName, CapabilityReading>): PackageReads =>
{
  throw new Error('Not built yet.');
};

// The named packages, and every open one that stands above one of them.
export const settleFaulty = (_reads: PackageReads, _names: PackageName[], _error: BellError): PackageReads =>
{
  throw new Error('Not built yet.');
};

export const settleEveryOpen = (_reads: PackageReads, _error: BellError): PackageReads =>
{
  throw new Error('Not built yet.');
};
