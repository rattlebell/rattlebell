import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { Version } from '@rattlebell/contract/versions';
import type { ContractsComparison } from '@rattlebell/contracts-comparison/contract-change';

import type { ContractsOrigin } from '../loaded-contracts.ts';

export type ComparedVersion = {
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
