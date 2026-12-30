import type { DependencyListName, ManifestAddition, ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { findDependencyList, getDirectDependencies } from '@rattlebell/contract/manifest';
import { findOwnEntry, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { buildCaretRange, isVersionSatisfying } from '@rattlebell/contract/versions';
import { formatLimitedList } from '@rattlebell/resolver/format-limited-list';
import { buildReleaseAgeExclusions, formatReleaseAgeExclusions } from '@rattlebell/resolver/version-refusals';

import type { CallOptions } from '../lib/shell-arguments.ts';
import type { ReleaseAgeHold } from './resolve.ts';

import { formatAddCommand, formatUpdateCommand } from '../lib/dependency-lists.ts';

type TakenVersion = ReleaseAgeHold['versions'][number];

type ExcludableVersion = TakenVersion & {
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
  // The calls that take them once a person wrote the entries by hand.
  commandsAfterEntries: string[];
};

// What a call of bell add writes to take proved versions. --allow-failed-proof refuses a version that is proved, so no
// such call writes to its list.
export type TakingCall = Exclude<ManifestAddition, { list: 'failedProofDependencies'; }>;

type ListedPackage = {
  // The list the call writes it to.
  list: TakingCall['list'];
  entry: TakingCall['entries'][number];
};

const takingListNames: TakingCall['list'][] = ['dependencies', 'unsafeDependencies'];

// So the line stays readable for a project of many young packages.
const NAMED_VERSION_MAX_COUNT = 5;

// bell add settles a caret range on the version it took, which a newer one can stand outside of. An override holds in
// place of the range.
const findOutgrownList = (manifest: ProjectManifest, taken: TakenVersion): DependencyListName | null =>
{
  const range = findOwnEntry(getDirectDependencies(manifest), taken.name);

  if (typeof range !== 'string' || findOwnEntry(manifest.overrides, taken.name) !== null)
  {
    return null;
  }

  return isVersionSatisfying(taken.version, range) ? null : findDependencyList(manifest, taken.name);
};

// null for a package the project does not list, which the call makes a new dependency.
export const findTakingList = (manifest: ProjectManifest, name: PackageName): TakingCall['list'] | null =>
{
  const list = findDependencyList(manifest, name);

  return list === 'failedProofDependencies' ? 'dependencies' : list;
};

// null for a package the project takes from no registry by itself, which bell add would make a new dependency.
const findListedPackage = (manifest: ProjectManifest, taken: TakenVersion): ListedPackage | null =>
{
  const list = findTakingList(manifest, taken.name);
  const range = findOwnEntry(getDirectDependencies(manifest), taken.name);

  if (list === null || typeof range !== 'string')
  {
    return null;
  }

  // A package that moves to another list takes a new range there.
  const isRangeKept = findDependencyList(manifest, taken.name) === list && findOutgrownList(manifest, taken) === null;

  return { list: list, entry: [taken.name, isRangeKept ? range : buildCaretRange(taken.version)] };
};

// The calls of bell add that together let the project take the proved versions, one per list of the manifest. null where
// the project does not list one of them itself.
export const listTakingCalls = (manifest: ProjectManifest, versions: TakenVersion[]): TakingCall[] | null =>
{
  const packages = versions.flatMap((taken) => findListedPackage(manifest, taken) ?? []);

  if (packages.length < versions.length)
  {
    return null;
  }

  return takingListNames.flatMap((list): TakingCall[] =>
  {
    const entries = packages.filter((listed) => listed.list === list).map((listed) => listed.entry);

    return entries.length === 0 ? [] : [{ list: list, entries: entries }];
  });
};

export const formatTakingCall = (params: {
  call: TakingCall;
  options: Omit<CallOptions, 'registry'>;
  // The value of --registry the call needs, null for none.
  registry: string | null;
}): string =>
{
  return formatAddCommand({
    options: params.options,
    registry: params.registry,
    packages: params.call.entries.map(([name, range]) => ({ name: name, range: range })),
    list: params.call.list,
  });
};

// The commands of listTakingCalls.
export const listTakingCommands = (params: {
  manifest: ProjectManifest;
  versions: TakenVersion[];
  options: Omit<CallOptions, 'registry'>;
  // The value of --registry the calls need, null for none.
  registry: string | null;
}): string[] | null =>
{
  const calls = listTakingCalls(params.manifest, params.versions);

  return calls === null
    ? null
    : calls.map((call) => formatTakingCall({ call: call, options: params.options, registry: params.registry }));
};

// bell add --allow-young moves a package off its lock only where the package needs a young version, its own or one below
// it. The call of one list can leave out the young one below that the call of another list takes, so of several calls
// each may name only packages that are too young themselves.
const isEachVersionReleased = (hold: ReleaseAgeHold, callCount: number): boolean =>
{
  const releasedNames = callCount === 1
    ? hold.namesNeedingYoungVersion
    : new Set(hold.youngVersions.map((young) => young.name));

  return hold.versions.every(({ name }) => releasedNames.has(name));
};

const listCommandsAfterEntries = (params: {
  manifest: ProjectManifest;
  versions: ExcludableVersion[];
  registry: string | null;
}): string[] =>
{
  const addCommands = listTakingCommands({
    manifest: params.manifest,
    versions: params.versions.filter(({ outgrownList }) => outgrownList !== null),
    options: {},
    registry: params.registry,
  }) ?? [];
  const updateNames = params.versions.filter(({ outgrownList }) => outgrownList === null)
    .map(({ name }) => name);

  if (updateNames.length === 0)
  {
    return addCommands;
  }

  const namedNames = updateNames.length > NAMED_VERSION_MAX_COUNT ? [] : updateNames;

  return [...addCommands, formatUpdateCommand({ options: {}, registry: params.registry, names: namedNames })];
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
  const addCommands = listTakingCommands({
    manifest: params.manifest,
    versions: params.hold.versions,
    options: { 'allow-young': true },
    registry: params.registry,
  });

  return {
    versions: versions,
    entries: buildReleaseAgeExclusions(params.hold.youngVersions.map((young) => young.name)),
    addCommands: addCommands !== null && isEachVersionReleased(params.hold, addCommands.length) ? addCommands : [],
    commandsAfterEntries: listCommandsAfterEntries({
      manifest: params.manifest,
      versions: versions,
      registry: params.registry,
    }),
  };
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

  return `To take ${versionsText} now, add ${formatReleaseAgeExclusions(exclusion.entries)}, then run ${
    formatCommands(exclusion.commandsAfterEntries)
  }.`;
};
