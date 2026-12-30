import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { Version } from '@rattlebell/contract/versions';
import type { ContractsComparison } from '@rattlebell/contracts-comparison/contract-change';

import { compareContracts } from '@rattlebell/contracts-comparison/compare-contracts';

import type { ContractsOrigin, LoadedContracts } from '../loaded-contracts.ts';

type ComparedVersion = {
  version: Version;
  // The one that read the version.
  compiler: CompilerIdentity;
  origin: ContractsOrigin;
};

// The comparison with the two versions it is about.
export type VersionsComparison = ContractsComparison & {
  before: ComparedVersion;
  after: ComparedVersion;
};

export type PackageComparisonCompared = VersionsComparison & {
  kind: 'compared';
};

export type PackageComparisonNotCompared = {
  kind: 'not-compared';
  // A sentence.
  reason: string;
};

// Of two versions of a package, one of which can lack its contracts.
export type PackageComparison = PackageComparisonCompared | PackageComparisonNotCompared;

const toComparedVersion = ({ document, origin }: LoadedContracts): ComparedVersion =>
{
  return { version: document.version, compiler: document.compiler, origin: origin };
};

export const compareLoadedContracts = (before: LoadedContracts, after: LoadedContracts): VersionsComparison =>
{
  return {
    before: toComparedVersion(before),
    after: toComparedVersion(after),
    ...compareContracts(before.document, after.document),
  };
};
