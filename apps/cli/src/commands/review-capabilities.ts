import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';

import type { CommandContext } from '../command.ts';
import type { CapabilityReview, ReviewedGraph } from '../resolve/capabilities/capability-review.ts';
import type { PackageReadings } from '../resolve/capabilities/package-reads.ts';
import type { LockedGraph } from '../toolchain/capability-readings.ts';
import type { ReviewingCommandText } from '../toolchain/host.ts';
import type { PlannedChange } from './install.ts';

import { listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { formatCapabilityNotice } from '../output/capability-blocks.ts';
import { buildCapabilityReview } from '../resolve/capabilities/capability-review.ts';
import { listLockedSources, listNamesToRead } from '../resolve/capabilities/locked-sources.ts';
import { listProvedLockedVersions } from '../resolve/locked-versions.ts';
import { loadLockedReadings } from '../toolchain/capability-readings.ts';
import { loadAnsweredLockedVersions } from './install.ts';

// For all readings of one change together, so no install waits for the compiler longer.
const READING_TIMEOUT_SECONDS = 20;

const emptyLockfile: LockfileFormat2 = { formatVersion: 2, packages: {} };

// What the registry packages of a change may do that they could not do before. Never fails: a package nobody could read
// stands in the answer with the reason.
export const reviewCapabilities = async (params: {
  context: CommandContext;
  commandText: ReviewingCommandText;
  change: PlannedChange;
}): Promise<CapabilityReview> =>
{
  const { loadDocument, locals, plan, previous } = params.change;
  const toolchain = plan.lockfile.toolchain ?? null;

  // With the compiler of the plan for both, so another pin alone is no change of a package.
  const buildLockedGraph = (lockfile: LockfileFormat2): LockedGraph =>
  {
    return {
      packages: lockfile.packages,
      locals: locals,
      sources: listLockedSources(lockfile, toolchain?.compilerIntegrity ?? null),
    };
  };

  const previousLockfile = previous.lockfile ?? emptyLockfile;
  const previousGraph = buildLockedGraph(previousLockfile);
  const nextGraph = buildLockedGraph(plan.lockfile);
  const names = listNamesToRead(previousGraph.sources, { lockfile: plan.lockfile, sources: nextGraph.sources });

  if (names.length === 0)
  {
    return { gained: [], unread: [] };
  }

  const readings = await loadLockedReadings({
    context: params.context,
    commandText: params.commandText,
    files: { project: { folderPath: previous.project.folderPath, manifest: plan.manifest }, lockfile: plan.lockfile },
    names: names,
    previous: previousGraph,
    next: nextGraph,
    timeoutSeconds: READING_TIMEOUT_SECONDS,
  });

  const loadReviewedGraph = async (
    lockfile: LockfileFormat2,
    graphReadings: PackageReadings,
  ): Promise<ReviewedGraph> =>
  {
    const { proved } = listProvedLockedVersions({
      locked: await loadAnsweredLockedVersions({
        loadDocument: loadDocument,
        versions: listLockedRegistryVersions(lockfile),
      }),
      compiler: toolchain?.compiler ?? null,
    });

    return { packages: lockfile.packages, readings: graphReadings, provedNames: new Set(proved) };
  };

  const review = buildCapabilityReview({
    names: names,
    previous: await loadReviewedGraph(previousLockfile, readings.previous),
    next: await loadReviewedGraph(plan.lockfile, readings.next),
  });
  const notice = formatCapabilityNotice(review);

  if (notice !== null)
  {
    params.context.report({ kind: 'notice', text: notice });
  }

  return review;
};
