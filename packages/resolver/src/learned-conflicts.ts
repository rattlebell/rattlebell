import type { PackageName } from '@rattlebell/contract/names';

import type { VersionSet } from './version-set.ts';

import { getOrBuildValue } from './get-or-build-value.ts';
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
    getOrBuildValue(params.learned, mendingName, () => []).push(params.conflict);
  }
};

type ConflictWalk<TConflict extends LearnableConflict> = {
  // The first conflict that stands, where the walk ends.
  standing: TConflict | null;
  // Each conflict before it that the name mends no more, with a name that still does.
  moved: Map<TConflict, PackageName>;
};

const walkConflicts = <TConflict extends LearnableConflict>(params: {
  conflicts: TConflict[];
  openVersions: OpenVersions;
  name: PackageName;
}): ConflictWalk<TConflict> =>
{
  const open = params.openVersions.get(params.name);
  const moved = new Map<TConflict, PackageName>();

  for (const conflict of params.conflicts)
  {
    if (canNameMend(open, conflict.mendingVersions.get(params.name) ?? EMPTY_VERSION_SET))
    {
      continue;
    }

    const mendingName = findMendingName(params.openVersions, conflict.mendingVersions);

    if (mendingName === null)
    {
      return { standing: conflict, moved: moved };
    }

    moved.set(conflict, mendingName);
  }

  return { standing: null, moved: moved };
};

const findStandingConflict = <TConflict extends LearnableConflict>(params: {
  learned: LearnedConflicts<TConflict>;
  openVersions: OpenVersions;
  name: PackageName;
}): TConflict | null =>
{
  const conflicts = params.learned.get(params.name) ?? [];
  const { standing, moved } = walkConflicts({
    conflicts: conflicts,
    openVersions: params.openVersions,
    name: params.name,
  });

  for (const [conflict, mendingName] of moved)
  {
    getOrBuildValue(params.learned, mendingName, () => []).push(conflict);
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
