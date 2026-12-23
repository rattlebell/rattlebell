import type { PackageName } from '@rattlebell/contract/names';

import type { VersionSet } from './version-set.ts';

import { EMPTY_VERSION_SET } from './version-set.ts';

// Every graph that requires each of these names, and holds each at none of its versions here, meets the conflict.
export type MendingVersions = Map<PackageName, VersionSet>;

// Per name the graph requires, the versions that all ranges on it admit; of a decided name its version alone.
export type OpenVersions = Map<PackageName, VersionSet>;

type LearnableConflict = {
  mendingVersions: MendingVersions;
};

// Each conflict under one name that could still mend it when the search last looked. Only a change of that name can
// bring the conflict about, so a step of the search reads the conflicts of the names it changes and no others.
export type LearnedConflicts<TConflict extends LearnableConflict> = Map<PackageName, TConflict[]>;

const canNameMend = (open: VersionSet | undefined, mending: VersionSet): boolean =>
{
  return open === undefined || (open & mending) !== EMPTY_VERSION_SET;
};

const findMendingName = (openVersions: OpenVersions, mendingVersions: MendingVersions): PackageName | null =>
{
  for (const [name, mending] of mendingVersions)
  {
    if (canNameMend(openVersions.get(name), mending))
    {
      return name;
    }
  }

  return null;
};

export const isConflictStanding = (openVersions: OpenVersions, mendingVersions: MendingVersions): boolean =>
{
  return findMendingName(openVersions, mendingVersions) === null;
};

const addConflict = <TConflict extends LearnableConflict>(params: {
  learned: LearnedConflicts<TConflict>;
  name: PackageName;
  conflict: TConflict;
}): void =>
{
  const conflicts = params.learned.get(params.name);

  if (conflicts === undefined)
  {
    params.learned.set(params.name, [params.conflict]);
  }
  else
  {
    conflicts.push(params.conflict);
  }
};

// Keeps nothing of a conflict that stands in this graph as well, because the search leaves the graph for it.
export const learnConflict = <TConflict extends LearnableConflict>(params: {
  learned: LearnedConflicts<TConflict>;
  openVersions: OpenVersions;
  conflict: TConflict;
}): void =>
{
  const mendingName = findMendingName(params.openVersions, params.conflict.mendingVersions);

  if (mendingName !== null)
  {
    addConflict({ learned: params.learned, name: mendingName, conflict: params.conflict });
  }
};

// The first conflict under the name that stands. Each one before it that the name mends no more moves under a name that
// still does.
const findStandingConflict = <TConflict extends LearnableConflict>(params: {
  learned: LearnedConflicts<TConflict>;
  openVersions: OpenVersions;
  name: PackageName;
}): TConflict | null =>
{
  const conflicts = params.learned.get(params.name) ?? [];
  const open = params.openVersions.get(params.name);
  const moved = new Set<TConflict>();
  let standing: TConflict | null = null;

  for (const conflict of conflicts)
  {
    if (canNameMend(open, conflict.mendingVersions.get(params.name) ?? EMPTY_VERSION_SET))
    {
      continue;
    }

    const mendingName = findMendingName(params.openVersions, conflict.mendingVersions);

    if (mendingName === null)
    {
      standing = conflict;

      break;
    }

    addConflict({ learned: params.learned, name: mendingName, conflict: conflict });
    moved.add(conflict);
  }

  if (moved.size > 0)
  {
    params.learned.set(params.name, conflicts.filter((conflict) => !moved.has(conflict)));
  }

  return standing;
};

// The first learned conflict that stands in the graph once these names changed in it.
export const findLearnedConflict = <TConflict extends LearnableConflict>(params: {
  learned: LearnedConflicts<TConflict>;
  openVersions: OpenVersions;
  changedNames: PackageName[];
}): TConflict | null =>
{
  for (const name of params.changedNames)
  {
    const standing = findStandingConflict({ learned: params.learned, openVersions: params.openVersions, name: name });

    if (standing !== null)
    {
      return standing;
    }
  }

  return null;
};
