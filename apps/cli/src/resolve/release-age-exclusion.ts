import type { DependencyListName, ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Range, Version } from '@rattlebell/contract/versions';

import {
  dependencyListNames,
  findDependencyList,
  getDirectDependencies,
  MANIFEST_FILE_NAME,
} from '@rattlebell/contract/manifest';
import { findOwnEntry, formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { isVersionSatisfying, rangeSchema } from '@rattlebell/contract/versions';

import type { AddedPackage } from '../lib/dependency-lists.ts';
import type { ReleaseAgeHold } from './resolve.ts';

import { formatAddCommand } from '../lib/dependency-lists.ts';
import { buildReleaseAgeExclusions, formatLimitedList, formatReleaseAgeExclusions } from './version-refusals.ts';

type ExcludableVersion = {
  name: PackageName;
  version: Version;
  // The list whose range has to admit the version first, null when bell update takes it as the project stands.
  outgrownList: DependencyListName | null;
};

// How to take now the proved versions an install left out for the minimum release age alone.
export type ReleaseAgeExclusion = {
  versions: ExcludableVersion[];
  // What minimumReleaseAgeExclude needs for them, which covers each package below them that is too young as well.
  entries: string[];
  // The calls of bell add --allow-young that together take them and write the entries, one per list of the manifest;
  // empty where no such calls take all of them.
  addCommands: string[];
};

type ListedPackage = AddedPackage & {
  // The list a call of bell add writes it to.
  list: DependencyListName;
};

// So the line stays readable for a project of many young packages.
const NAMED_VERSION_MAX_COUNT = 5;

const buildCaretRange = (version: Version): Range =>
{
  return rangeSchema.parse(`^${version}`);
};

// bell add settles a caret range on the version it took, which a newer one can stand outside of. An override holds in
// place of the range.
const findOutgrownList = (
  manifest: ProjectManifest,
  held: ReleaseAgeHold['versions'][number],
): DependencyListName | null =>
{
  const range = findOwnEntry(getDirectDependencies(manifest), held.name);

  if (typeof range !== 'string' || findOwnEntry(manifest.overrides, held.name) !== null)
  {
    return null;
  }

  return isVersionSatisfying(held.version, range) ? null : findDependencyList(manifest, held.name);
};

// null for a package the project takes from no registry by itself, which bell add would make a new dependency.
const findListedPackage = (manifest: ProjectManifest, excludable: ExcludableVersion): ListedPackage | null =>
{
  const list = findDependencyList(manifest, excludable.name);
  const range = findOwnEntry(getDirectDependencies(manifest), excludable.name);

  if (list === null || typeof range !== 'string')
  {
    return null;
  }

  // --allow-failed-proof refuses a version that is proved, as each of these is.
  if (list === 'failedProofDependencies')
  {
    return { name: excludable.name, range: buildCaretRange(excludable.version), list: 'dependencies' };
  }

  return {
    name: excludable.name,
    range: excludable.outgrownList === null ? range : buildCaretRange(excludable.version),
    list: list,
  };
};

// bell add --allow-young moves a package off its lock only where the package needs an entry that still lacks. So one
// call has to name packages that each need one, and of several calls none may write the entry another one stands on.
const isEachPackageReleased = (packages: ListedPackage[], hold: ReleaseAgeHold): boolean =>
{
  if (new Set(packages.map(({ list }) => list)).size <= 1)
  {
    return packages.every(({ name }) => hold.namesNeedingExclusion.has(name));
  }

  const entries: string[] = buildReleaseAgeExclusions(hold.youngVersions.map((young) => young.name));

  return packages.every(({ name }) => entries.includes(name));
};

const listAddCommands = (params: {
  packages: ListedPackage[];
  // The value of --registry the calls need, null for none.
  registry: string | null;
}): string[] =>
{
  return dependencyListNames.flatMap((list) =>
  {
    const [first, ...further] = params.packages.filter((listed) => listed.list === list);

    return first === undefined
      ? []
      : [formatAddCommand({
        options: { 'allow-young': true, 'registry': params.registry },
        packages: [first, ...further],
        list: list,
      })];
  });
};

export const buildReleaseAgeExclusion = (params: {
  // As the install wrote it.
  manifest: ProjectManifest;
  hold: ReleaseAgeHold;
  // The value of --registry a further call needs, null for none.
  registry: string | null;
}): ReleaseAgeExclusion =>
{
  const versions = params.hold.versions.map((held): ExcludableVersion =>
  {
    return { ...held, outgrownList: findOutgrownList(params.manifest, held) };
  });
  const packages = versions.flatMap((excludable) => findListedPackage(params.manifest, excludable) ?? []);
  const isTakenByCalls = packages.length === versions.length && isEachPackageReleased(packages, params.hold);

  return {
    versions: versions,
    entries: buildReleaseAgeExclusions(params.hold.youngVersions.map((young) => young.name)),
    addCommands: isTakenByCalls ? listAddCommands({ packages: packages, registry: params.registry }) : [],
  };
};

const listCommands = (versions: ExcludableVersion[]): string[] =>
{
  const addCommands = versions.flatMap(({ name, version, outgrownList }) =>
  {
    return outgrownList === null
      ? []
      : [formatAddCommand({
        options: {},
        packages: [{ name: name, range: buildCaretRange(version) }],
        list: outgrownList,
      })];
  });
  const updateNames = versions.filter(({ outgrownList }) => outgrownList === null)
    .map(({ name }) => formatPackageDisplayName(name));

  if (updateNames.length === 0)
  {
    return addCommands;
  }

  const updateCommand = updateNames.length > NAMED_VERSION_MAX_COUNT
    ? 'bell update'
    : `bell update ${updateNames.join(' ')}`;

  return [...addCommands, updateCommand];
};

const formatCommands = (commands: string[]): string =>
{
  return commands.map((command) => `\`${command}\``).join(' and ');
};

export const formatReleaseAgeExclusion = (exclusion: ReleaseAgeExclusion): string =>
{
  const versionsText = formatLimitedList({
    texts: exclusion.versions.map(({ name, version }) => formatPackageVersionDisplayName(name, version)),
    limit: NAMED_VERSION_MAX_COUNT,
    separator: ', ',
  });

  if (exclusion.addCommands.length > 0)
  {
    return `To take ${versionsText} now, run ${formatCommands(exclusion.addCommands)}.`;
  }

  return `To take ${versionsText} now, add ${
    formatReleaseAgeExclusions(exclusion.entries)
  } to minimumReleaseAgeExclude in ${MANIFEST_FILE_NAME}, then run ${
    formatCommands(listCommands(exclusion.versions))
  }.`;
};
