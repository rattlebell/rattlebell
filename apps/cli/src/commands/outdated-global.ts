import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { PackageDocument, PackageVersion } from '@rattlebell/contract/package-document';
import type { Version } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { isVersionResolvable } from '@rattlebell/contract/package-document';
import {
  anyVersionRange,
  compareVersions,
  findNewestVersion,
  isVersionSatisfying,
} from '@rattlebell/contract/versions';

import type { CandidateContext, CandidateRefusal, CombinationRefusal } from '@rattlebell/resolver/version-refusals';
import type { Command } from '../command.ts';
import type { Block, RichText } from '../output/blocks.ts';
import type { ResolvedPackage } from '../resolve/published-package.ts';
import type { LocalBuild, PlannedCommand } from './keep-programs.ts';
import type { PlannedUpdate, UpdateRun } from './kept-package-updates.ts';

import { findCandidateRefusal, formatVersionRefusal } from '@rattlebell/resolver/version-refusals';
import { buildStatus } from '../output/blocks.ts';
import { buildKeptPackageContext, parseKeptCompilerPath } from './keep-programs.ts';
import { buildFailedPackageBlock, listUpdateSteps, nothingKeptBlock } from './kept-command-blocks.ts';
import { buildUpdateRun, planKeptPackageUpdates } from './kept-package-updates.ts';
import { formatProofState } from './published-program.ts';
import { parseReleasedNames } from './update.ts';

type OutdatedKeptPackageOutdated = LocalBuild & {
  kind: 'outdated';
  name: PackageName;
  keptVersion: Version;
  // The version bell update -g would leave the package at, the kept one where it would not move it.
  updateVersion: Version;
  // Whether bell update -g would change anything, which it can at the same version too.
  hasUpdate: boolean;
  // The newest release that is published and not yanked, or updateVersion where that is newer.
  newestVersion: Version;
  // Why bell does not take the newest version now. null where it does, and where it finds no versions of the packages
  // below it to take it with.
  newestRefusal: CandidateRefusal | CombinationRefusal | null;
  // As bell update -g would leave them.
  commands: PlannedCommand[];
  removedCommands: ProgramName[];
};

type OutdatedKeptPackageFailed = {
  kind: 'failed';
  name: PackageName;
  // null where nobody can read the record.
  keptVersion: Version | null;
  // What bell update -g would end with for the package.
  error: BellError;
};

type OutdatedKeptPackage = OutdatedKeptPackageOutdated | OutdatedKeptPackageFailed;

export type OutdatedGlobalResult = {
  // How many kept packages it looked at, those without an entry included.
  checkedPackageCount: number;
  packages: OutdatedKeptPackage[];
};

// A prerelease is taken by its name alone, so none is news to a package that is kept at another version.
const findNewestRelease = (document: PackageDocument): PackageVersion | null =>
{
  return findNewestVersion(document.versions.filter((version) =>
  {
    return isVersionResolvable(version) && isVersionSatisfying(version.version, anyVersionRange);
  }));
};

type NewestVersion = Pick<OutdatedKeptPackageOutdated, 'newestVersion' | 'newestRefusal'>;

const findNewest = (document: PackageDocument, resolved: ResolvedPackage, context: CandidateContext): NewestVersion =>
{
  const release = findNewestRelease(document);
  const updateVersion = resolved.version.version;

  if (release === null || compareVersions(release.version, updateVersion) <= 0)
  {
    return { newestVersion: updateVersion, newestRefusal: null };
  }

  const passed = resolved.passedOver.find((passedVersion) => passedVersion.version === release.version);

  return {
    newestVersion: release.version,
    newestRefusal: passed?.reason
      ?? findCandidateRefusal({ context: context, name: resolved.name, version: release }),
  };
};

// null for a package that is on its newest version and that an update would leave as it is.
const findOutdatedKeptPackage = async (
  run: UpdateRun,
  planned: PlannedUpdate,
): Promise<OutdatedKeptPackage | null> =>
{
  if (planned.kind === 'failed')
  {
    return { kind: 'failed', name: planned.name, keptVersion: planned.keptVersion, error: planned.error };
  }

  const { keptPackage, loaded, plan, foreseen } = planned;
  // The plan has read it, and the loader keeps it.
  const document = await run.loadDocument(keptPackage.name);

  if (!document.success)
  {
    return { kind: 'failed', name: keptPackage.name, keptVersion: keptPackage.version, error: document.error };
  }

  const newest = findNewest(
    document.value,
    loaded.resolved,
    buildKeptPackageContext({
      context: run.context,
      keptPackage: keptPackage,
      young: { kind: 'wait' },
    }),
  );

  if (!plan.isChanged && newest.newestVersion === keptPackage.version)
  {
    return null;
  }

  return {
    kind: 'outdated',
    name: keptPackage.name,
    keptVersion: keptPackage.version,
    updateVersion: loaded.resolved.version.version,
    hasUpdate: plan.isChanged,
    ...newest,
    ...foreseen.localBuild,
    commands: foreseen.commands,
    removedCommands: foreseen.removedCommands,
  };
};

const buildUpdateCell = (outdated: OutdatedKeptPackageOutdated): RichText =>
{
  const isSameVersionChanged = outdated.hasUpdate && outdated.updateVersion === outdated.keptVersion;

  return isSameVersionChanged
    ? [{ role: 'content', text: outdated.updateVersion }, { role: 'aside', text: ' (its commands change)' }]
    : outdated.updateVersion;
};

const buildNewestCell = (outdated: OutdatedKeptPackageOutdated): RichText =>
{
  if (outdated.newestVersion === outdated.updateVersion)
  {
    return outdated.newestVersion;
  }

  const reasonText = outdated.newestRefusal === null
    ? 'bell finds no versions of its dependencies to take it with'
    : formatVersionRefusal(outdated.newestRefusal);

  return [{ role: 'content', text: outdated.newestVersion }, { role: 'aside', text: ` (${reasonText})` }];
};

const formatProofStates = (commands: PlannedCommand[]): string =>
{
  return [...new Set(commands.map((command) => formatProofState(command.origin)))].join(', ');
};

const listOutdatedTables = (packages: OutdatedKeptPackageOutdated[]): Block[] =>
{
  const rows = packages.map((outdated): RichText[] =>
  {
    return [
      formatPackageDisplayName(outdated.name),
      outdated.keptVersion,
      buildUpdateCell(outdated),
      formatProofStates(outdated.commands),
      buildNewestCell(outdated),
    ];
  });

  return rows.length === 0
    ? []
    : [{ kind: 'table', header: ['Package', 'Kept', 'Update', 'Programs', 'Newest'], rows: rows }];
};

export const outdatedGlobalCommand: Command<'outdated -g', OutdatedGlobalResult> = {
  run: async (input, context): Promise<BellResult<OutdatedGlobalResult>> =>
  {
    const { usage } = commandCatalogue['outdated -g'];
    const names = parseReleasedNames(input.positionals, usage);

    if (!names.success)
    {
      return names;
    }

    const compiler = parseKeptCompilerPath('outdated -g', context, input.options.compiler);

    if (!compiler.success)
    {
      return compiler;
    }

    const run = buildUpdateRun(context, { compilerFolderPath: compiler.value, isConfirmed: false, isDryRun: true });
    const planned = await planKeptPackageUpdates(run, { names: names.value, usage: usage });

    if (!planned.success)
    {
      return planned;
    }

    const found = await Promise.all(planned.value.map((update) => findOutdatedKeptPackage(run, update)));

    return {
      success: true,
      value: {
        checkedPackageCount: planned.value.length,
        packages: found.filter((outdated) => outdated !== null),
      },
    };
  },
  blocks: (result) =>
  {
    if (result.checkedPackageCount === 0)
    {
      return [nothingKeptBlock];
    }

    if (result.packages.length === 0)
    {
      return [buildStatus({ state: 'done', title: 'Every listed package is on its newest version' })];
    }

    const outdated = result.packages.filter((entry) => entry.kind === 'outdated');
    const failed = result.packages.filter((entry) => entry.kind === 'failed');

    return [
      ...listOutdatedTables(outdated),
      ...failed.map((entry) =>
      {
        return buildFailedPackageBlock(`An update of ${formatPackageDisplayName(entry.name)} would fail`, entry.error);
      }),
      ...listUpdateSteps(outdated.filter((entry) => entry.hasUpdate)),
    ];
  },
  exitStatus: (result) => result.packages.some((entry) => entry.kind === 'failed') ? 1 : 0,
};
