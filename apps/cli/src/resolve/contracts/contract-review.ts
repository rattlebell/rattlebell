import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { listWeakeningChanges } from '@rattlebell/contracts-comparison/contract-change';

import type { ServedContracts, ServedContractsServed, UnservedContractsCause } from '../loaded-contracts.ts';
import type { PackageComparisonCompared, PackageComparisonNotCompared } from './versions-comparison.ts';

import { formatDiffCommand } from './diff-command.ts';
import { compareLoadedContracts } from './versions-comparison.ts';

export type ReviewComparisonNotCompared = PackageComparisonNotCompared & {
  // The version whose contracts this run did not get, the earlier one where it got neither.
  versionWithoutContracts: Version;
  // request-failed: the registry gave no answer; the reason is that of its error, whose fix opens this one.
  cause: UnservedContractsCause | 'request-failed';
  // Whole sentences.
  fix: string;
};

export type PackageMove = {
  name: PackageName;
  previousVersion: Version;
  version: Version;
};

// A registry package that goes from one version to another.
export type ReviewedPackage = PackageMove & {
  // Shows every change, and builds what the registry lacks. A result holds no registry, which the call can need.
  diffCommand: string;
  comparison: PackageComparisonCompared | ReviewComparisonNotCompared;
};

export type ContractReview = {
  // By name.
  packages: ReviewedPackage[];
};

// Also a move nobody could compare, since nothing tells that it keeps what a caller relies on.
export const isWeakerMove = ({ comparison }: ReviewedPackage): boolean =>
{
  switch (comparison.kind)
  {
    case 'compared':
      return listWeakeningChanges(comparison).length > 0;
    case 'not-compared':
      return true;
  }
};

// Whether no version of the package can be compared, since the one it leaves has no contracts.
export const isPreviousVersionWithoutContracts = ({ comparison, previousVersion }: ReviewedPackage): boolean =>
{
  return comparison.kind === 'not-compared' && comparison.versionWithoutContracts === previousVersion;
};

// Whether the version is one that --no-weaker-contracts leaves out for this entry, which stands for every version but
// the locked one where that one has no contracts.
export const isVersionLeftOut = (reviewed: ReviewedPackage, version: Version): boolean =>
{
  return isPreviousVersionWithoutContracts(reviewed)
    ? version !== reviewed.previousVersion
    : version === reviewed.version;
};

// What the entry stands for, with a mark where nobody could compare it.
export const formatLeftOutVersion = (reviewed: ReviewedPackage): string =>
{
  const versionText = isPreviousVersionWithoutContracts(reviewed)
    ? `every version of ${formatPackageDisplayName(reviewed.name)} but ${reviewed.previousVersion}`
    : formatPackageVersionDisplayName(reviewed.name, reviewed.version);

  return reviewed.comparison.kind === 'not-compared' ? `${versionText} (not compared)` : versionText;
};

const formatUnservedReason = (
  cause: Exclude<UnservedContractsCause, 'offline'>,
  versionText: string,
): string =>
{
  switch (cause)
  {
    case 'pending':
      return `The registry has not made the contracts of ${versionText} yet.`;
    case 'none':
      return `The registry holds no contracts of ${versionText}.`;
    case 'not-found':
      return `The registry knows no contracts of ${versionText}.`;
  }
};

// One text for every package, so a report names it once.
const formatLaterDiffAdvice = (registry: string | null): string =>
{
  const diffCommand = formatDiffCommand({ name: null, before: null, after: null, registry: registry });

  return `compare the two versions of each package with \`${diffCommand}\`.`;
};

const buildNotServedComparison = (params: {
  name: PackageName;
  versionWithoutContracts: Version;
  cause: UnservedContractsCause;
  diffCommand: string;
  registry: string | null;
}): ReviewComparisonNotCompared =>
{
  if (params.cause === 'offline')
  {
    return {
      kind: 'not-compared',
      versionWithoutContracts: params.versionWithoutContracts,
      cause: params.cause,
      reason: 'This run is offline, so nobody asked the registry for the contracts.',
      fix: `Once the network is there, ${formatLaterDiffAdvice(params.registry)}`,
    };
  }

  return {
    kind: 'not-compared',
    versionWithoutContracts: params.versionWithoutContracts,
    cause: params.cause,
    reason: formatUnservedReason(
      params.cause,
      formatPackageVersionDisplayName(params.name, params.versionWithoutContracts),
    ),
    fix: `Run \`${params.diffCommand}\`, which builds the contracts the registry lacks.`,
  };
};

const readSide = (params: {
  name: PackageName;
  version: Version;
  answer: BellResult<ServedContracts>;
  diffCommand: string;
  registry: string | null;
}): ServedContractsServed | ReviewComparisonNotCompared =>
{
  if (!params.answer.success)
  {
    // Another run of a finished update moves nothing, so it compares nothing either.
    const laterText = `Once the registry answers, ${formatLaterDiffAdvice(params.registry)}`;

    return {
      kind: 'not-compared',
      versionWithoutContracts: params.version,
      cause: 'request-failed',
      reason: params.answer.error.message,
      fix: `${params.answer.error.fix} ${laterText}`,
    };
  }

  switch (params.answer.value.kind)
  {
    case 'served':
      return params.answer.value;
    case 'not-served':
      return buildNotServedComparison({
        name: params.name,
        versionWithoutContracts: params.version,
        cause: params.answer.value.cause,
        diffCommand: params.diffCommand,
        registry: params.registry,
      });
  }
};

const compareSides = (
  before: ServedContractsServed | ReviewComparisonNotCompared,
  after: ServedContractsServed | ReviewComparisonNotCompared,
): ReviewedPackage['comparison'] =>
{
  if (before.kind === 'not-compared')
  {
    return before;
  }

  if (after.kind === 'not-compared')
  {
    return after;
  }

  return { kind: 'compared', ...compareLoadedContracts(before.contracts, after.contracts) };
};

export const reviewPackageMove = (params: {
  move: PackageMove;
  // What the registry said of each of the two versions.
  before: BellResult<ServedContracts>;
  after: BellResult<ServedContracts>;
  // The value of --registry a call needs, null for none.
  registry: string | null;
}): ReviewedPackage =>
{
  const diffCommand = formatDiffCommand({
    name: params.move.name,
    before: params.move.previousVersion,
    after: params.move.version,
    registry: params.registry,
  });
  const readMoveSide = (
    sideVersion: Version,
    answer: BellResult<ServedContracts>,
  ): ServedContractsServed | ReviewComparisonNotCompared =>
  {
    return readSide({
      name: params.move.name,
      version: sideVersion,
      answer: answer,
      diffCommand: diffCommand,
      registry: params.registry,
    });
  };

  return {
    name: params.move.name,
    previousVersion: params.move.previousVersion,
    version: params.move.version,
    diffCommand: diffCommand,
    comparison: compareSides(
      readMoveSide(params.move.previousVersion, params.before),
      readMoveSide(params.move.version, params.after),
    ),
  };
};
