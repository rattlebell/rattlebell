import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { Integrity } from '@rattlebell/contract/versions';

import type { CommandContext } from '../command.ts';
import type { InstalledProjectFiles } from '../lib/project-files.ts';
import type { LockedSources } from '../resolve/capabilities/locked-sources.ts';
import type { PackageReadings } from '../resolve/capabilities/package-reads.ts';
import type { LocalPackage } from '../resolve/resolve.ts';
import type { ReviewingCommandText } from './host.ts';
import type { OpenedBuildRun } from './project-run.ts';

export type ProjectCapabilityReadings = {
  readings: PackageReadings;
  // Of the project itself, by which a known proof is found; null where the run of the project gave no answer.
  proofInputDigest: Integrity | null;
};

// Every package of an installed project and the project itself, each read anew, and what may be kept is kept.
export const readProjectCapabilities = (_params: {
  context: CommandContext;
  opened: OpenedBuildRun;
  // Of the lockfile of the project.
  sources: Map<PackageName, LockedSources>;
}): Promise<ProjectCapabilityReadings> =>
{
  throw new Error('Not built yet.');
};

export type LockedGraph = {
  packages: LockfileFormat2['packages'];
  // The path packages of the graph.
  locals: Record<PackageName, LocalPackage>;
  sources: Map<PackageName, LockedSources>;
};

export type LockedGraphReadings = {
  previous: PackageReadings;
  next: PackageReadings;
};

// The kept readings of the names in both graphs, and the compiler only for what the store lacks. It downloads nothing.
export const loadLockedReadings = (_params: {
  context: CommandContext;
  commandText: ReviewingCommandText;
  // Whose pin and lock name the toolchain.
  files: InstalledProjectFiles;
  names: PackageName[];
  previous: LockedGraph;
  next: LockedGraph;
  // Counts from the call on, the opening of the toolchain included.
  timeoutSeconds: number;
}): Promise<LockedGraphReadings> =>
{
  throw new Error('Not built yet.');
};
