import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ManifestDependencyLists } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { getDirectDependencies } from '@rattlebell/contract/manifest';
import { findOwnEntry, listPackageEntries, listPackageNames } from '@rattlebell/contract/names';

import type { DependencyChainLink } from './dependency-chains.ts';

import { collectDependents } from './locked-packages.ts';

type Packages = LockfileFormat2['packages'];
type Parents = Map<PackageName, PackageName[]>;
type Lengths = Map<PackageName, number>;

// The shortest remaining length, including both ends. Walking back from the target visits each package once.
const measureLengths = (parents: Parents, target: PackageName, blocked: Set<PackageName>): Lengths =>
{
  const lengths = new Map([[target, 1]]);

  for (const [name, length] of lengths)
  {
    for (const parent of parents.get(name) ?? [])
    {
      if (!lengths.has(parent) && !blocked.has(parent))
      {
        lengths.set(parent, length + 1);
      }
    }
  }

  return lengths;
};

type Branch = { name: PackageName; copies: number; };

// A lockfile can repeat an edge. Group the copies of a chain together just as sorting the full answer does.
const listBranches = (names: PackageName[]): Branch[] =>
{
  const branches: Branch[] = [];

  for (const name of names.toSorted(compareCodeUnits))
  {
    const last = branches.at(-1);

    if (last?.name === name)
    {
      last.copies++;
    }
    else
    {
      branches.push({ name: name, copies: 1 });
    }
  }

  return branches;
};

type Step = {
  branches: ArrayIterator<Branch>;
  copies: number;
  remaining: number;
  lengths: Lengths;
  avoidingPrefix?: Lengths;
};

// Visit one length at a time in name order. A shorter prefix can reach several longer chains. Keep the
// least length deferred along the way, so a long straight chain needs only one walk of its links.
export const findFirstChains = (params: {
  manifest: ManifestDependencyLists;
  packages: Packages;
  targetName: PackageName;
  limit: number;
}): { chains: DependencyChainLink[][]; hasMore: boolean; } =>
{
  const parents = collectDependents(listPackageEntries(params.packages));
  const roots = listBranches(listPackageNames(getDirectDependencies(params.manifest)));
  const children = new Map<PackageName, Branch[]>();
  const chains: DependencyChainLink[][] = [];
  const chain: DependencyChainLink[] = [];
  const onChain = new Set<PackageName>();
  const lengths = measureLengths(parents, params.targetName, onChain);
  let nextLength = 0;

  while (Number.isFinite(nextLength))
  {
    const length = nextLength;
    nextLength = Infinity;
    const pending: Step[] = [{ branches: roots.values(), copies: 1, remaining: Infinity, lengths: lengths }];

    while (pending.length > 0)
    {
      const current = pending.at(-1);
      const next = current?.branches.next();

      if (current === undefined || next === undefined || next.done === true)
      {
        pending.pop();
        const last = chain.pop();

        if (last !== undefined)
        {
          onChain.delete(last.name);
        }

        continue;
      }

      const { name, copies } = next.value;
      let available = current.lengths;
      let remaining = available.get(name);

      if (remaining === undefined || onChain.has(name))
      {
        continue;
      }

      // A shortest suffix decreases the remaining length at every step. Only a step away from the target
      // can lead back through the prefix. Then measure again, excluding every package on the chain so far.
      if (remaining > current.remaining && chain.length + remaining <= length)
      {
        current.avoidingPrefix ??= measureLengths(parents, params.targetName, onChain);
        available = current.avoidingPrefix;
        remaining = available.get(name);

        if (remaining === undefined)
        {
          continue;
        }
      }

      const minimum = chain.length + remaining;

      if (minimum > length)
      {
        nextLength = Math.min(nextLength, minimum);
        continue;
      }

      const locked = findOwnEntry(params.packages, name);

      if (locked === null)
      {
        continue;
      }

      const link = { name: name, locked: locked };
      const count = Math.min(params.limit + 1, current.copies * copies);

      if (name === params.targetName)
      {
        if (minimum === length)
        {
          for (let index = 0; index < count; index++)
          {
            if (chains.length === params.limit)
            {
              return { chains: chains, hasMore: true };
            }

            chains.push([...chain, link]);
          }
        }

        continue;
      }

      const branches = children.get(name) ?? listBranches(locked.dependencies);
      children.set(name, branches);
      onChain.add(name);
      chain.push(link);
      pending.push({ branches: branches.values(), copies: count, remaining: remaining, lengths: available });
    }
  }

  return { chains: chains, hasMore: false };
};
