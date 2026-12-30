import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';

import type { ContractReview, PackageMove, ReviewedPackage } from '../resolve/contracts/contract-review.ts';
import type { ServedContractsReader } from '../toolchain/served-contracts.ts';

import { listPackageChanges } from '../lib/locked-packages.ts';
import { reviewPackageMove } from '../resolve/contracts/contract-review.ts';

export type ContractsSource = {
  // One per run of a command, so the run asks for each version once.
  reader: ServedContractsReader;
  // The value of --registry a call needs, null for none.
  registry: string | null;
};

// In the order of the moves. It asks the registry alone, for all of them ahead, and builds nothing.
export const loadReviewedMoves = async (source: ContractsSource, moves: PackageMove[]): Promise<ReviewedPackage[]> =>
{
  await source.reader.loadAhead(moves.flatMap(({ name, previousVersion, version }) =>
  {
    return [{ name: name, version: previousVersion }, { name: name, version: version }];
  }));

  return Promise.all(moves.map(async (move) =>
  {
    return reviewPackageMove({
      move: move,
      before: await source.reader.load({ name: move.name, version: move.previousVersion }),
      after: await source.reader.load({ name: move.name, version: move.version }),
      registry: source.registry,
    });
  }));
};

// A package that is new or gone has no pair to compare.
export const loadContractReview = async (params: {
  source: ContractsSource;
  // null for a project without one, where every package is new.
  previousLockfile: LockfileFormat2 | null;
  lockfile: LockfileFormat2;
}): Promise<ContractReview> =>
{
  const moves = listPackageChanges(params.previousLockfile, params.lockfile.packages).flatMap((change): PackageMove[] =>
  {
    return change.kind === 'moved'
      ? [{ name: change.name, previousVersion: change.leftVersion, version: change.tookVersion }]
      : [];
  });

  return { packages: await loadReviewedMoves(params.source, moves) };
};
