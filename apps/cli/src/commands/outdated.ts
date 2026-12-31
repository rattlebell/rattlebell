import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageVersion, VersionCheckJudgment } from '@rattlebell/contract/package-document';
import type { Range, Version } from '@rattlebell/contract/versions';
import type {
  CandidateRefusal,
  CombinationRefusal,
  ReleaseAgeWait,
  VersionRefusalNotAccepted,
} from '@rattlebell/resolver/version-refusals';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { collectResults } from '@rattlebell/contract/errors';
import { getDirectDependencies, MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { findOwnEntry, formatPackageDisplayName } from '@rattlebell/contract/names';
import { findNewestResolvableVersion } from '@rattlebell/contract/package-document';
import { buildLatestRange, compareVersions, isVersionSatisfying } from '@rattlebell/contract/versions';
import {
  buildCandidateContext,
  findBindingAcceptanceRefusal,
  findBindingReleaseAgeWait,
  findPlatformRefusal,
  formatVersionRefusal,
  hideNoVersion,
  isCombinationRefusal,
} from '@rattlebell/resolver/version-refusals';

import type { Command } from '../command.ts';
import type { Block, RichText } from '../output/blocks.ts';
import type { AnsweredLockedVersion, DeprecatedVersion } from '../resolve/locked-versions.ts';
import type { PassedOverPackage } from '../resolve/resolve.ts';

import { formatUpdateCommand } from '../lib/dependency-lists.ts';
import { formatCount } from '../lib/format-count.ts';
import { findRegistryVersion, listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { nameEachMissingDocument } from '../lib/offline.ts';
import { loadInstalledProjectFiles } from '../lib/project-files.ts';
import { loadLocalPackages } from '../lib/project.ts';
import {
  buildNext,
  buildNote,
  buildStatus,
  parseAsideProse,
  shouldShowDetail,
  toStepCommand,
} from '../output/blocks.ts';
import { listDeprecatedBlocks } from '../output/install-report.ts';
import { loadAnsweredLockedVersions } from '../resolve/load-documents.ts';
import { listDeprecatedVersions } from '../resolve/locked-versions.ts';
import { buildRunDocumentLoader, planResolvedInstall } from './install.ts';
import { buildRunToolchainLoader } from './toolchain-entry.ts';
import { findReleasedNames, parseReleasedNames } from './update.ts';

type OutdatedPackage = {
  name: PackageName;
  // The root rattlebell.json declares it, in any of its lists of dependencies.
  isDirect: boolean;
  lockedVersion: Version;
  // null when bell update would drop the package from rattlebell.lock.
  updateVersion: Version | null;
  newestVersion: Version;
  // Only for a registry dependency whose own range --latest could change.
  newestOutsideRange?: Range;
  // Follows from newestReleaseAgeWait, and stays because scripts read it from the --json result.
  newestComesOfAgeAt: string | null;
  // null when the minimum release age admits the newest version, or when it skips that age to close an advisory.
  newestReleaseAgeWait: ReleaseAgeWait | null;
  // The override of rattlebell.json the newest version falls outside; null when no override keeps it out.
  newestOutsideOverride: Range | null;
  // Follows from newestPlatformRefusal, and stays because scripts read it from the --json result.
  newestPlatformCheckState: VersionCheckJudgment['state'];
  // Why that state holds the newest version back, null when it is accepted.
  newestPlatformRefusal: VersionRefusalNotAccepted | null;
  // Why the platform rule holds back a newest version whose state is accepted, null when it does not.
  newestCombinationRefusal: CombinationRefusal | null;
};

export type OutdatedResult = {
  // The packages the call named, which the lists below hold alone; null when it named none.
  namedPackages: PackageName[] | null;
  packages: OutdatedPackage[];
  // Of every asked package, also of one that is on its newest version.
  deprecated: DeprecatedVersion[];
};

// The document tells the unlisted combinations, also of a version outside the ranges, which the plan never lists. A
// graph no combination lets the version into only the plan of bell update knows.
const findNewestCombinationRefusal = (params: {
  name: PackageName;
  manifest: ProjectManifest;
  compiler: CompilerIdentity | null;
  newest: PackageVersion;
  passedOver: PassedOverPackage[];
}): CombinationRefusal | null =>
{
  const acceptanceRefusal = findBindingAcceptanceRefusal({
    root: params.manifest,
    compiler: params.compiler,
    name: params.name,
    version: params.newest,
  });

  if (acceptanceRefusal !== null)
  {
    return isCombinationRefusal(acceptanceRefusal) ? acceptanceRefusal : null;
  }

  const passed = params.passedOver.find((passedPackage) => passedPackage.name === params.name);
  const refused = passed?.passedOver.find((passedVersion) => passedVersion.version === params.newest.version);

  return refused !== undefined && isCombinationRefusal(refused.reason) ? refused.reason : null;
};

const findOutdatedPackage = (params: {
  locked: AnsweredLockedVersion;
  manifest: ProjectManifest;
  // The one the project has now.
  lockfile: LockfileFormat2;
  // As bell update would write it; its compiler judges the newest version.
  planned: LockfileFormat2;
  passedOver: PassedOverPackage[];
  now: Date;
}): BellResult<OutdatedPackage | null> =>
{
  const { document, name, version: lockedVersion } = params.locked;

  if (!document.success)
  {
    return document;
  }

  const newest = findNewestResolvableVersion(document.value.versions);

  // A lock above the newest version is a yanked or unpublished one, which bell update moves away from as well.
  if (newest === null || compareVersions(newest.version, lockedVersion) === 0)
  {
    return { success: true, value: null };
  }

  const compiler = params.planned.toolchain?.compiler ?? null;
  const releaseAgeWait = findBindingReleaseAgeWait({
    context: buildCandidateContext({
      root: params.manifest,
      compiler: compiler,
      now: params.now,
      locked: params.lockfile,
    }),
    document: document.value,
    version: newest,
  });
  const override = findOwnEntry(params.manifest.overrides, name);
  const outsideOverride = override !== null && !isVersionSatisfying(newest.version, override) ? override : null;
  const declared = findOwnEntry(params.manifest.dependencies, name);
  const outsideRange =
    typeof declared === 'string' && override === null && !isVersionSatisfying(newest.version, declared)
      ? declared
      : null;
  const platformRefusal = findPlatformRefusal(newest, compiler);

  return {
    success: true,
    value: {
      name: name,
      isDirect: findOwnEntry(getDirectDependencies(params.manifest), name) !== null,
      lockedVersion: lockedVersion,
      updateVersion: findRegistryVersion(findOwnEntry(params.planned.packages, name)),
      newestVersion: newest.version,
      ...(outsideRange === null ? {} : { newestOutsideRange: outsideRange }),
      newestComesOfAgeAt: releaseAgeWait?.comesOfAgeAt ?? null,
      newestReleaseAgeWait: releaseAgeWait,
      newestOutsideOverride: outsideOverride,
      newestPlatformCheckState: platformRefusal?.state ?? 'accepted',
      newestPlatformRefusal: platformRefusal,
      newestCombinationRefusal: findNewestCombinationRefusal({
        name: name,
        manifest: params.manifest,
        compiler: compiler,
        newest: newest,
        passedOver: params.passedOver,
      }),
    },
  };
};

// Direct dependencies first, then indirect ones, each group by name.
const compareOutdatedPackages = (left: OutdatedPackage, right: OutdatedPackage): number =>
{
  if (left.isDirect !== right.isDirect)
  {
    return left.isDirect ? -1 : 1;
  }

  return compareCodeUnits(left.name, right.name);
};

// A young version reads as proved or as what else holds it back, so one the platform has not accepted never looks like
// one that only has to wait.
const listNewestRefusals = (outdated: OutdatedPackage): (CandidateRefusal | CombinationRefusal)[] =>
{
  const combinationRefusal = outdated.newestCombinationRefusal;
  const missingCombinations = combinationRefusal?.kind === 'combination-missing' ? [combinationRefusal] : [];
  const unlistedCombinations = combinationRefusal?.kind === 'combinations-unlisted' ? combinationRefusal : null;
  const acceptanceRefusal = outdated.newestPlatformRefusal ?? unlistedCombinations;

  if (outdated.newestReleaseAgeWait !== null)
  {
    return [
      { kind: 'too-young', ...outdated.newestReleaseAgeWait, acceptanceRefusal: acceptanceRefusal },
      ...missingCombinations,
    ];
  }

  return acceptanceRefusal === null ? missingCombinations : [acceptanceRefusal, ...missingCombinations];
};

// The refusals stand in parentheses after the version, an override that keeps it out after them.
const buildNewestCell = (outdated: OutdatedPackage): RichText =>
{
  const refusalText = listNewestRefusals(outdated).map((refusal) => ` (${formatVersionRefusal(refusal)})`).join('');
  const overrideText = outdated.newestOutsideOverride === null
    ? ''
    : `, outside the override ${outdated.newestOutsideOverride} of ${MANIFEST_FILE_NAME}`;

  return [
    { role: 'content', text: outdated.newestVersion },
    { role: 'aside', text: `${refusalText}${overrideText}` },
  ];
};

const listOutdatedTables = (packages: OutdatedPackage[]): Block[] =>
{
  const rows = packages.map((outdated): RichText[] =>
  {
    return [
      formatPackageDisplayName(outdated.name),
      outdated.isDirect ? 'direct' : 'indirect',
      outdated.lockedVersion,
      outdated.updateVersion ?? 'removed',
      buildNewestCell(outdated),
    ];
  });

  // A table without rows would draw its header alone.
  return rows.length === 0
    ? []
    : [{ kind: 'table', header: ['Package', 'Dependency', 'Locked', 'Update', 'Newest'], rows: rows }];
};

const listHiddenIndirectBlocks = (params: {
  hiddenCount: number;
  listedCount: number;
}): Block[] =>
{
  if (params.hiddenCount === 0)
  {
    return [];
  }

  const countText = formatCount(params.hiddenCount, 'indirect package is', 'indirect packages are');
  const outdatedText = params.listedCount === 0 ? 'outdated' : 'outdated too';
  const pronoun = params.hiddenCount === 1 ? 'it' : 'them';

  return [buildNote(parseAsideProse(`${countText} ${outdatedText}, \`--verbose\` lists ${pronoun}`))];
};

// Try a change of ranges only when an ordinary update would do nothing. The whole graph still has to resolve.
const listLatestSteps = (listed: OutdatedPackage[]): Block[] =>
{
  const names = listed.filter((outdated) =>
  {
    return outdated.newestOutsideRange !== undefined && listNewestRefusals(outdated).length === 0
      && compareVersions(outdated.newestVersion, outdated.lockedVersion) > 0
      && isVersionSatisfying(
        outdated.newestVersion,
        buildLatestRange(outdated.newestOutsideRange, outdated.lockedVersion),
      );
  }).map(({ name }) => name);

  if (names.length === 0)
  {
    return [];
  }

  return [
    buildNext({
      command: toStepCommand(formatUpdateCommand({ options: { latest: true }, registry: null, names: names })),
      text: `try changing the ranges in ${MANIFEST_FILE_NAME}`,
    }),
  ];
};

export const outdatedCommand: Command<'outdated', OutdatedResult> = {
  run: async (input, context) =>
  {
    const usage = commandCatalogue.outdated.usage;
    const names = parseReleasedNames(input.positionals, usage);

    if (!names.success)
    {
      return names;
    }

    const files = await loadInstalledProjectFiles(
      context.cwd,
      ['bell outdated', ...input.positionals].join(' '),
    );

    if (!files.success)
    {
      return files;
    }

    const { project, lockfile } = files.value;
    const released = findReleasedNames({ names: names.value, lockfile: lockfile, usage: usage });

    if (!released.success)
    {
      return released;
    }

    const locals = await loadLocalPackages(project);

    if (!locals.success)
    {
      return locals;
    }

    // One loader for the resolution and the newest versions, so each document is fetched once.
    const loadDocument = buildRunDocumentLoader(context);
    const now = context.now();
    const plan = await planResolvedInstall({
      context: context,
      loadDocument: loadDocument,
      loadToolchains: buildRunToolchainLoader(context),
      manifest: project.manifest,
      lockfile: lockfile,
      locals: locals.value,
      released: released.value,
      young: { kind: 'wait' },
      isVersionHidden: hideNoVersion,
    });

    if (!plan.success)
    {
      return plan;
    }

    const planned = plan.value.lockfile;
    // A package the project now takes from a path has no newer version in the registry, so its document is not read.
    const asked = listLockedRegistryVersions(lockfile).filter((locked) =>
    {
      return released.value.has(locked.name) && findOwnEntry(planned.packages, locked.name)?.source !== 'path';
    });

    return nameEachMissingDocument(loadDocument, async (loadAskedDocument): Promise<BellResult<OutdatedResult>> =>
    {
      const answered = await loadAnsweredLockedVersions({ loadDocument: loadAskedDocument, versions: asked });
      const collected = collectResults(answered.map((locked) =>
      {
        return findOutdatedPackage({
          locked: locked,
          manifest: project.manifest,
          lockfile: lockfile,
          planned: planned,
          passedOver: plan.value.passedOver,
          now: now,
        });
      }));

      if (!collected.success)
      {
        return collected;
      }

      const packages = collected.value.filter((outdated): outdated is OutdatedPackage => outdated !== null);

      return {
        success: true,
        value: {
          namedPackages: names.value,
          packages: packages.toSorted(compareOutdatedPackages),
          deprecated: listDeprecatedVersions(answered),
        },
      };
    });
  },
  blocks: (result, reader) =>
  {
    const deprecatedBlocks = listDeprecatedBlocks(result.deprecated);

    if (result.packages.length === 0)
    {
      return [
        buildStatus({ state: 'done', title: 'Every listed package is on its newest version' }),
        ...deprecatedBlocks,
      ];
    }

    const listsIndirect = result.namedPackages !== null || shouldShowDetail(reader);
    const listed = result.packages.filter((outdated) => outdated.isDirect || listsIndirect);
    // A hidden package moves with the update as well.
    const isUpdateUseful = result.packages.some((outdated) => outdated.updateVersion !== outdated.lockedVersion);
    // With the same names, since the Update column holds what that call would lock.
    const updateCommand = toStepCommand(formatUpdateCommand({
      options: {},
      registry: null,
      names: result.namedPackages ?? [],
    }));

    return [
      ...listOutdatedTables(listed),
      ...listHiddenIndirectBlocks({ hiddenCount: result.packages.length - listed.length, listedCount: listed.length }),
      ...deprecatedBlocks,
      ...(isUpdateUseful ? [buildNext({ command: updateCommand, text: null })] : listLatestSteps(listed)),
    ];
  },
};
