import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';

import type { CommandContext } from '../command.ts';
import type { CapabilityReview, ReviewedGraph } from '../resolve/capabilities/capability-review.ts';
import type { PackageReadings } from '../resolve/capabilities/package-reads.ts';
import type { LockedGraph } from '../toolchain/capability-readings.ts';
import type { ReviewingCommandText } from '../toolchain/host.ts';
import type { PlannedChange } from './install.ts';

import { listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { formatCapabilityNotice } from '../output/capability-blocks.ts';
import { buildCapabilityReview, emptyCapabilityReview } from '../resolve/capabilities/capability-review.ts';
import { listLockedSources, listVersionsToRead } from '../resolve/capabilities/locked-sources.ts';
import { listProvedLockedVersions } from '../resolve/locked-versions.ts';
import { loadLockedReadings } from '../toolchain/capability-readings.ts';
import { loadAnsweredLockedVersions } from './install.ts';

// For all readings of one change together, so no install waits for the compiler longer.
const READING_TIMEOUT_SECONDS = 20;

const emptyLockfile: LockfileFormat2 = { formatVersion: 2, packages: {} };

// What the registry packages of a change may do that they could not do before. Fails for an interrupt alone: a package
// nobody could read stands in the answer with the reason.
export const reviewCapabilities = async (params: {
  context: CommandContext;
  commandText: ReviewingCommandText;
  change: PlannedChange;
}): Promise<BellResult<CapabilityReview>> =>
{
  const toolchain = params.change.plan.lockfile.toolchain ?? null;

  // With the compiler of the plan for both, so another pin alone is no change of a package.
  const buildLockedGraph = (lockfile: LockfileFormat2): LockedGraph =>
  {
    return {
      packages: lockfile.packages,
      locals: params.change.locals,
      sources: listLockedSources(lockfile, toolchain?.compilerIntegrity ?? null),
    };
  };

  const previousLockfile = params.change.previous.lockfile ?? emptyLockfile;
  const previousGraph = buildLockedGraph(previousLockfile);
  const nextGraph = buildLockedGraph(params.change.plan.lockfile);
  const versions = listVersionsToRead(previousGraph.sources, {
    lockfile: params.change.plan.lockfile,
    sources: nextGraph.sources,
  });

  if (versions.length === 0)
  {
    return { success: true, value: emptyCapabilityReview };
  }

  const readings = await loadLockedReadings({
    context: params.context,
    commandText: params.commandText,
    files: {
      project: { folderPath: params.change.previous.project.folderPath, manifest: params.change.plan.manifest },
      lockfile: params.change.plan.lockfile,
    },
    names: versions.map((locked) => locked.name),
    previous: previousGraph,
    next: nextGraph,
    timeoutSeconds: READING_TIMEOUT_SECONDS,
  });

  if (!readings.success)
  {
    return readings;
  }

  const loadReviewedGraph = async (
    lockfile: LockfileFormat2,
    graphReadings: PackageReadings,
  ): Promise<ReviewedGraph> =>
  {
    const { proved } = listProvedLockedVersions({
      locked: await loadAnsweredLockedVersions({
        loadDocument: params.change.loadDocument,
        versions: listLockedRegistryVersions(lockfile),
      }),
      compiler: toolchain?.compiler ?? null,
    });

    return { readings: graphReadings, provedNames: new Set(proved) };
  };

  const review = buildCapabilityReview({
    versions: versions,
    previous: {
      ...await loadReviewedGraph(previousLockfile, readings.value.previous),
      packages: previousLockfile.packages,
    },
    next: await loadReviewedGraph(params.change.plan.lockfile, readings.value.next),
  });
  const notice = formatCapabilityNotice(review);

  if (notice !== null)
  {
    params.context.report({ kind: 'notice', text: notice });
  }

  return { success: true, value: review };
};
