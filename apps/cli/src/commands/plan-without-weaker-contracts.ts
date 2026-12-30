import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';

import { collectEachResult } from '@rattlebell/contract/errors';
import { formatShortList } from '@rattlebell/resolver/format-limited-list';
import { getOrBuildValue } from '@rattlebell/resolver/get-or-build-value';
import { listVersionsSatisfyingAll } from '@rattlebell/resolver/search';
import { buildCandidateContext, listCandidateVersions } from '@rattlebell/resolver/version-refusals';

import type { CallOptions } from '../lib/shell-arguments.ts';
import type { ContractReview, PackageMove, ReviewedPackage } from '../resolve/contracts/contract-review.ts';
import type { HeldBackPackage, HeldBackPackageToTake, ReleasedNames } from '../resolve/contracts/held-back-packages.ts';
import type { LoadDocument } from '../resolve/resolve.ts';
import type { ResolvedInstallPlan } from './install.ts';
import type { ContractsSource } from './review-contracts.ts';

import { formatUpdateCommand } from '../lib/dependency-lists.ts';
import { findLockedVersion, listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { listVersionsBetween } from '../lib/versions-between.ts';
import {
  formatLeftOutVersion,
  isPreviousVersionWithoutContracts,
  isWeakerMove,
} from '../resolve/contracts/contract-review.ts';
import { findLeftOutEntry, listHeldBackPackages } from '../resolve/contracts/held-back-packages.ts';
import { loadDocuments } from '../resolve/load-documents.ts';
import { isVersionRefusalError } from '../resolve/published-package.ts';
import { loadReviewedMoves } from './review-contracts.ts';

// How many reasons why a version was not compared one error names, since each can be of a version of its own.
const UNCOMPARED_REASON_MAX_COUNT = 3;

export type ReviewedInstallPlan = ResolvedInstallPlan & {
  contracts: ContractReview;
};

type ResolveCall = (names: ReleasedNames) => Promise<BellResult<ResolvedInstallPlan>>;

type PlanningParams = {
  source: ContractsSource;
  // Of the run, which lists every version.
  loadDocument: LoadDocument;
  now: Date;
  previousLockfile: LockfileFormat2 | null;
  // Leaves out the versions the entries stand for.
  loadReviewedPlan: (leftOut: ReviewedPackage[]) => Promise<BellResult<ReviewedInstallPlan>>;
  // Resolves what a call of bell update with the names would, on the project the plan leaves.
  resolveNextCall: (plan: ReviewedInstallPlan, names: ReleasedNames) => ReturnType<ResolveCall>;
  // Those of the call that the command to take a version anyway repeats.
  updateOptions: Omit<CallOptions, 'registry'>;
  // Those of the call.
  updateNames: ReleasedNames;
  // The call itself without --no-weaker-contracts.
  unrestrictedCommand: string;
};

type TakingCommand = Pick<HeldBackPackage, 'updateCommand' | 'updateCommandProject'>;

// A plan beside the versions left out for it.
type PlanningRound = {
  plan: ReviewedInstallPlan;
  leftOut: ReviewedPackage[];
};

const listWeakerMoves = (plan: ReviewedInstallPlan): ReviewedPackage[] =>
{
  return plan.contracts.packages.filter(isWeakerMove);
};

// Every version the plan could take between the locked one and the one taken, that no round before left out. One that
// only another graph admits is judged in the round that takes it.
const loadMovesBetween = async (params: {
  planning: PlanningParams;
  round: PlanningRound;
  reviewed: ReviewedPackage;
}): Promise<BellResult<PackageMove[]>> =>
{
  const document = await params.planning.loadDocument(params.reviewed.name);

  if (!document.success)
  {
    return document;
  }

  const candidates = listCandidateVersions({
    context: buildCandidateContext({
      root: params.round.plan.manifest,
      compiler: params.round.plan.lockfile.toolchain?.compiler ?? null,
      now: params.planning.now,
      locked: params.planning.previousLockfile,
    }),
    name: params.reviewed.name,
    document: document.value,
  });
  const admitted = listVersionsSatisfyingAll(
    candidates,
    params.round.plan.requirements.filter((requirement) => requirement.name === params.reviewed.name),
  );
  const moves = listVersionsBetween(admitted, { from: params.reviewed.previousVersion, to: params.reviewed.version })
    .map((candidate): PackageMove =>
    {
      return {
        name: params.reviewed.name,
        previousVersion: params.reviewed.previousVersion,
        version: candidate.version,
      };
    });

  return {
    success: true,
    value: moves.filter((move) =>
    {
      return findLeftOutEntry({ leftOut: params.round.leftOut, name: move.name, version: move.version }) === null;
    }),
  };
};

// What the next round leaves out: the versions taken, and those before them that weaken too, so a package far behind
// costs one round. A package whose locked version has no contracts stands with one entry for all of its versions.
const loadEntriesToLeaveOut = async (
  planning: PlanningParams,
  round: PlanningRound,
): Promise<BellResult<ReviewedPackage[]>> =>
{
  const weaker = listWeakerMoves(round.plan);
  const movesBetween = await collectEachResult(
    weaker.filter((reviewed) => !isPreviousVersionWithoutContracts(reviewed)),
    (reviewed) => loadMovesBetween({ planning: planning, round: round, reviewed: reviewed }),
  );

  if (!movesBetween.success)
  {
    return movesBetween;
  }

  const reviewedBetween = await loadReviewedMoves(planning.source, movesBetween.value.flat());

  return { success: true, value: [...weaker, ...reviewedBetween.filter(isWeakerMove)] };
};

// Whole sentences, each once.
const listUncomparedReasons = (leftOut: ReviewedPackage[]): string[] =>
{
  const reasons = leftOut.flatMap(({ comparison }) => comparison.kind === 'not-compared' ? [comparison.reason] : []);

  return [...new Set(reasons)];
};

// A resolution stood before versions were left out, so the option is the cause. The advice of the resolver, and its code
// for a version it refused, would speak of a registry without these versions.
const buildNoGraphLeftError = (params: {
  error: BellError;
  leftOut: ReviewedPackage[];
  unrestrictedCommand: string;
}): BellError =>
{
  const hasGivenUp = params.error.code === 'resolution-gave-up';
  const outcomeText = hasGivenUp
    ? 'the search for versions that fit together gave up, so a set of them may still exist'
    : 'no set of versions fits together';
  const leftOutText = formatShortList(params.leftOut.map(formatLeftOutVersion));

  return {
    code: hasGivenUp ? 'resolution-gave-up' : 'resolution-conflict',
    message: [
      `With --no-weaker-contracts, ${outcomeText}. The option held back for their contracts: ${leftOutText}.`,
      ...listUncomparedReasons(params.leftOut).slice(0, UNCOMPARED_REASON_MAX_COUNT),
    ].join(' '),
    fix:
      `Run \`${params.unrestrictedCommand}\` without the option, which takes the newest versions and warns of each weaker contract.`,
  };
};

// The first plan that weakens nothing. Each round leaves out a version more, so the rounds end.
const loadLastRound = async (
  planning: PlanningParams,
  unrestricted: ReviewedInstallPlan,
): Promise<BellResult<PlanningRound>> =>
{
  let round: PlanningRound = { plan: unrestricted, leftOut: [] };

  while (listWeakerMoves(round.plan).length > 0)
  {
    const entriesToLeaveOut = await loadEntriesToLeaveOut(planning, round);

    if (!entriesToLeaveOut.success)
    {
      return entriesToLeaveOut;
    }

    const leftOut = [...round.leftOut, ...entriesToLeaveOut.value];
    const plan = await planning.loadReviewedPlan(leftOut);

    if (!plan.success)
    {
      return isVersionRefusalError(plan.error)
        ? {
          success: false,
          error: buildNoGraphLeftError({
            error: plan.error,
            leftOut: leftOut,
            unrestrictedCommand: planning.unrestrictedCommand,
          }),
        }
        : plan;
    }

    round = { plan: plan.value, leftOut: leftOut };
  }

  return { success: true, value: round };
};

// Several packages held back can try the same call, such as the one of every package, so each resolves once.
const memoizeCalls = (resolveCall: ResolveCall): ResolveCall =>
{
  const resolutions = new Map<string, ReturnType<ResolveCall>>();

  return (names) =>
  {
    const callKey = names === null ? '' : names.toSorted().join(' ');

    return getOrBuildValue(resolutions, callKey, () => resolveCall(names));
  };
};

// The first call that takes the version on the project the update leaves. One whose resolution fails takes nothing. Where
// none does, the call of the update without the option, which the unrestricted plan proved on the project before.
const loadTakingCommand = async (params: {
  planning: PlanningParams;
  // On the project the update leaves.
  resolveCall: ResolveCall;
  toTake: HeldBackPackageToTake;
}): Promise<TakingCommand> =>
{
  const isVersionTaken = (plan: ResolvedInstallPlan): boolean =>
  {
    const version = findLockedVersion(plan.lockfile, params.toTake.heldBack.name);

    return version === params.toTake.heldBack.heldBackVersion;
  };
  const formatCall = (names: ReleasedNames): string =>
  {
    return formatUpdateCommand({
      options: params.planning.updateOptions,
      registry: params.planning.source.registry,
      names: names ?? [],
    });
  };

  for (const names of params.toTake.callsToTry)
  {
    const resolved = await params.resolveCall(names);

    if (resolved.success && isVersionTaken(resolved.value))
    {
      return { updateCommand: formatCall(names), updateCommandProject: 'updated' };
    }
  }

  return { updateCommand: formatCall(params.planning.updateNames), updateCommandProject: 'previous' };
};

const loadHeldBackPackages = async (params: {
  planning: PlanningParams;
  plan: ReviewedInstallPlan;
  toTake: HeldBackPackageToTake[];
}): Promise<HeldBackPackage[]> =>
{
  const resolveCall = memoizeCalls((names) => params.planning.resolveNextCall(params.plan, names));

  return Promise.all(params.toTake.map(async (toTake): Promise<HeldBackPackage> =>
  {
    const command = await loadTakingCommand({
      planning: params.planning,
      resolveCall: resolveCall,
      toTake: toTake,
    });

    return { ...toTake.heldBack, ...command };
  }));
};

// Takes for each package the newest version that weakens nothing against the locked one, by all rules of the resolver,
// and names what this held back.
export const planWithoutWeakerContracts = async (
  params: PlanningParams,
): Promise<BellResult<ReviewedInstallPlan & { heldBack: HeldBackPackage[]; }>> =>
{
  const unrestricted = await params.loadReviewedPlan([]);

  if (!unrestricted.success)
  {
    return unrestricted;
  }

  const last = await loadLastRound(params, unrestricted.value);

  if (!last.success)
  {
    return last;
  }

  const lockedVersions = [unrestricted.value, last.value.plan].flatMap(({ lockfile }) =>
  {
    return listLockedRegistryVersions(lockfile);
  });
  const documents = await loadDocuments(params.loadDocument, new Set(lockedVersions.map(({ name }) => name)));

  if (!documents.success)
  {
    return documents;
  }

  const heldBack = await loadHeldBackPackages({
    planning: params,
    plan: last.value.plan,
    toTake: listHeldBackPackages({
      previous: params.previousLockfile,
      unrestricted: unrestricted.value,
      plan: last.value.plan,
      root: last.value.plan.manifest,
      documents: new Map(documents.value.map((document) => [document.name, document])),
      leftOut: last.value.leftOut,
    }),
  });

  return { success: true, value: { ...last.value.plan, heldBack: heldBack } };
};
