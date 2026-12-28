import type { DependencyListName, ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { findDependencyList, getDirectDependencies, MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { findOwnEntry, formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { isVersionSatisfying, rangeSchema } from '@rattlebell/contract/versions';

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
};

// So the line stays readable for a project of many young packages.
const NAMED_VERSION_MAX_COUNT = 5;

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

export const buildReleaseAgeExclusion = (manifest: ProjectManifest, hold: ReleaseAgeHold): ReleaseAgeExclusion =>
{
  return {
    versions: hold.versions.map((held): ExcludableVersion =>
    {
      return { ...held, outgrownList: findOutgrownList(manifest, held) };
    }),
    entries: buildReleaseAgeExclusions(hold.youngVersions.map((young) => young.name)),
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
        packages: [{ name: name, range: rangeSchema.parse(`^${version}`) }],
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

export const formatReleaseAgeExclusion = (exclusion: ReleaseAgeExclusion): string =>
{
  const versionsText = formatLimitedList({
    texts: exclusion.versions.map(({ name, version }) => formatPackageVersionDisplayName(name, version)),
    limit: NAMED_VERSION_MAX_COUNT,
    separator: ', ',
  });

  const commandsText = listCommands(exclusion.versions).map((command) => `\`${command}\``).join(' and ');

  return `To take ${versionsText} now, add ${
    formatReleaseAgeExclusions(exclusion.entries)
  } to minimumReleaseAgeExclude in ${MANIFEST_FILE_NAME}, then run ${commandsText}.`;
};
