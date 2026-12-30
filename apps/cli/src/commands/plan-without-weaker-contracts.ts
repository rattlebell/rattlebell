import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';

import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { formatShortList } from '@rattlebell/resolver/format-limited-list';
import { getOrBuildValue } from '@rattlebell/resolver/get-or-build-value';
import { buildCandidateContext, listCandidateVersions } from '@rattlebell/resolver/version-refusals';

import type { CallOptions } from '../lib/shell-arguments.ts';
import type { ContractReview, PackageMove, ReviewedPackage } from '../resolve/contracts/contract-review.ts';
import type { HeldBackPackage } from '../resolve/contracts/held-back-packages.ts';
import type { HiddenVersions } from '../resolve/hidden-versions.ts';
import type { LoadDocument } from '../resolve/resolve.ts';
import type { ResolvedInstallPlan } from './install.ts';
import type { ContractsSource } from './review-contracts.ts';

import { listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { listVersionsBetween } from '../lib/versions-between.ts';
import { isPreviousVersionMissing, isWeakerMove } from '../resolve/contracts/contract-review.ts';
import { listHeldBackPackages } from '../resolve/contracts/held-back-packages.ts';
import { isVersionRefusalError } from '../resolve/published-package.ts';
import { loadReviewedMoves } from './review-contracts.ts';

export type ReviewedInstallPlan = ResolvedInstallPlan & {
  contracts: ContractReview;
};

type Documents = Map<PackageName, PackageDocument>;

const loadDocuments = async (
  loadDocument: LoadDocument,
  names: Iterable<PackageName>,
): Promise<BellResult<Documents>> =>
{
  const documents: Documents = new Map();

  for (const name of names)
  {
    const document = await loadDocument(name);

    if (!document.success)
    {
      return document;
    }

    documents.set(name, document.value);
  }

  return { success: true, value: documents };
};

const getDocument = (documents: Documents, name: PackageName): PackageDocument =>
{
  const document = documents.get(name);

  if (document === undefined)
  {
    throw new Error(`Nobody loaded the document of ${name}.`);
  }

  return document;
};

type HidingInputs = {
  source: ContractsSource;
  plan: ReviewedInstallPlan;
  // Of each package of weaker and hidden.
  documents: Documents;
  // The moves of the plan that weaken.
  weaker: ReviewedPackage[];
  // Of the rounds before.
  hidden: ReviewedPackage[];
  now: Date;
  previousLockfile: LockfileFormat2 | null;
};

// Every version the resolver may take between the locked one and the one taken, that no round before hid.
const listMovesBetween = (inputs: HidingInputs, reviewed: ReviewedPackage): PackageMove[] =>
{
  const { name, previousVersion, version } = reviewed;
  const hiddenVersions = new Set(
    inputs.hidden.filter((earlier) => earlier.name === name).map((earlier) => earlier.version),
  );
  const candidates = listCandidateVersions({
    context: buildCandidateContext({
      root: inputs.plan.manifest,
      compiler: inputs.plan.lockfile.toolchain?.compiler ?? null,
      now: inputs.now,
      locked: inputs.previousLockfile,
    }),
    name: name,
    document: getDocument(inputs.documents, name),
  });

  return listVersionsBetween(candidates, { from: previousVersion, to: version })
    .filter((candidate) => !hiddenVersions.has(candidate.version))
    .map((candidate) => ({ name: name, previousVersion: previousVersion, version: candidate.version }));
};

// What the next round leaves out: the versions taken, and those before them that weaken too, so a package far behind
// costs one round. A package whose locked version has no contracts stands with one entry for all of its versions.
const loadVersionsToHide = async (inputs: HidingInputs): Promise<ReviewedPackage[]> =>
{
  const movesBetween = inputs.weaker
    .filter((reviewed) => !isPreviousVersionMissing(reviewed))
    .flatMap((reviewed) => listMovesBetween(inputs, reviewed));
  const reviewedBetween = await loadReviewedMoves(inputs.source, movesBetween);

  return [...inputs.weaker, ...reviewedBetween.filter(isWeakerMove)];
};

const buildHiddenVersions = (hidden: ReviewedPackage[], documents: Documents): HiddenVersions =>
{
  const hiddenVersions: HiddenVersions = new Map();

  for (const reviewed of hidden)
  {
    const versions = getOrBuildValue(hiddenVersions, reviewed.name, () => new Set());
    const leftOut = isPreviousVersionMissing(reviewed)
      ? getDocument(documents, reviewed.name).versions
        .map(({ version }) => version)
        .filter((version) => version !== reviewed.previousVersion)
      : [reviewed.version];

    for (const version of leftOut)
    {
      versions.add(version);
    }
  }

  return hiddenVersions;
};

const formatHiddenVersion = (reviewed: ReviewedPackage): string =>
{
  return isPreviousVersionMissing(reviewed)
    ? `every version of ${formatPackageDisplayName(reviewed.name)} but ${reviewed.previousVersion}`
    : formatPackageVersionDisplayName(reviewed.name, reviewed.version);
};

// A resolution stood before versions were left out, so the option is the cause, and the advice of the resolver would
// speak of a registry without these versions.
const buildNoGraphLeftError = (params: {
  error: BellError;
  hidden: ReviewedPackage[];
  unrestrictedCommand: string;
}): BellError =>
{
  const outcomeText = params.error.code === 'resolution-gave-up'
    ? 'the search for versions that fit together gave up, so a set of them may still exist'
    : 'no set of versions fits together';

  return {
    code: 'resolution-conflict',
    message: `With --no-weaker-contracts, ${outcomeText}. The option held back for their contracts: ${
      formatShortList(params.hidden.map(formatHiddenVersion))
    }.`,
    fix:
      `Run \`${params.unrestrictedCommand}\` without the option, which takes the newest versions and warns of each weaker contract.`,
  };
};

// Takes for each package the newest version that weakens nothing against the locked one, by all rules of the resolver,
// and names what this held back. Each round leaves out a version more, so the rounds end.
export const planWithoutWeakerContracts = async (params: {
  source: ContractsSource;
  // Of the run, which lists every version.
  loadDocument: LoadDocument;
  now: Date;
  previousLockfile: LockfileFormat2 | null;
  loadReviewedPlan: (hiddenVersions: HiddenVersions) => Promise<BellResult<ReviewedInstallPlan>>;
  // Those of the call that the command to take a version anyway repeats.
  updateOptions: Omit<CallOptions, 'registry'>;
  // The call itself without --no-weaker-contracts.
  unrestrictedCommand: string;
}): Promise<BellResult<ReviewedInstallPlan & { heldBack: HeldBackPackage[]; }>> =>
{
  const unrestricted = await params.loadReviewedPlan(new Map());

  if (!unrestricted.success)
  {
    return unrestricted;
  }

  const hidden: ReviewedPackage[] = [];
  let plan = unrestricted.value;
  let weaker = plan.contracts.packages.filter(isWeakerMove);

  while (weaker.length > 0)
  {
    const documents = await loadDocuments(
      params.loadDocument,
      new Set([...hidden, ...weaker].map((reviewed) => reviewed.name)),
    );

    if (!documents.success)
    {
      return documents;
    }

    hidden.push(
      ...await loadVersionsToHide({
        source: params.source,
        plan: plan,
        documents: documents.value,
        weaker: weaker,
        hidden: hidden,
        now: params.now,
        previousLockfile: params.previousLockfile,
      }),
    );

    const next = await params.loadReviewedPlan(buildHiddenVersions(hidden, documents.value));

    if (!next.success)
    {
      return isVersionRefusalError(next.error)
        ? {
          success: false,
          error: buildNoGraphLeftError({
            error: next.error,
            hidden: hidden,
            unrestrictedCommand: params.unrestrictedCommand,
          }),
        }
        : next;
    }

    plan = next.value;
    weaker = plan.contracts.packages.filter(isWeakerMove);
  }

  const documents = await loadDocuments(
    params.loadDocument,
    listLockedRegistryVersions(plan.lockfile).map(({ name }) => name),
  );

  if (!documents.success)
  {
    return documents;
  }

  return {
    success: true,
    value: {
      ...plan,
      heldBack: listHeldBackPackages({
        previous: params.previousLockfile,
        unrestricted: unrestricted.value,
        plan: plan,
        hidden: hidden,
        documents: documents.value,
        updateOptions: params.updateOptions,
        registry: params.source.registry,
      }),
    },
  };
};
