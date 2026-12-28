import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageVersion, VersionCheckJudgment } from '@rattlebell/contract/package-document';
import type { Range, Version } from '@rattlebell/contract/versions';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { collectResults } from '@rattlebell/contract/errors';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { getDirectDependencies, MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { findOwnEntry, formatPackageDisplayName, listPackageNames } from '@rattlebell/contract/names';
import { findNewestResolvableVersion } from '@rattlebell/contract/package-document';
import { compareVersions, isVersionSatisfying } from '@rattlebell/contract/versions';

import type { Command } from '../command.ts';
import type { RichText } from '../output/blocks.ts';
import type { LoadDocument, PassedOverPackage } from '../resolve/resolve.ts';
import type {
  CandidateRefusal,
  CombinationRefusal,
  ReleaseAgeWait,
  VersionRefusalNotAccepted,
} from '../resolve/version-refusals.ts';

import { findRegistryVersion, listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { findAbsentPackagesError } from '../lib/package-arguments.ts';
import { loadInstalledProjectFiles } from '../lib/project-files.ts';
import { loadLocalPackages } from '../lib/project.ts';
import { buildNext, buildStatus } from '../output/blocks.ts';
import {
  findBindingAcceptanceRefusal,
  findPlatformRefusal,
  findReleaseAgeWait,
  formatVersionRefusal,
  isCombinationRefusal,
} from '../resolve/version-refusals.ts';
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
  // Follows from newestReleaseAgeWait, and stays because scripts read it from the --json result.
  newestComesOfAgeAt: string | null;
  // null when the minimum release age admits the newest version.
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
  packages: OutdatedPackage[];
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

// The names --direct lists: the direct dependencies among the packages the lockfile locks from the registry, or those of
// them a call names. An indirect name is refused, since a list without it would read as if it were on its newest version.
const findListedDirectNames = (params: {
  // null when the call names no package.
  names: PackageName[] | null;
  lockfile: LockfileFormat2;
  directNames: Set<PackageName>;
}): BellResult<PackageName[]> =>
{
  const lockedDirectNames = listLockedRegistryVersions(params.lockfile)
    .map((locked) => locked.name)
    .filter((name) => params.directNames.has(name));

  if (params.names === null)
  {
    return { success: true, value: lockedDirectNames };
  }

  const indirectError = findAbsentPackagesError({
    names: params.names,
    heldNames: lockedDirectNames,
    usage: commandCatalogue.outdated.usage,
    heldText: `the direct dependencies ${LOCKFILE_FILE_NAME} locks from the registry`,
    formatMessage: (indirectList, directList) =>
    {
      return `${MANIFEST_FILE_NAME} lists no dependency ${indirectList}, and --direct lists direct dependencies alone; those ${LOCKFILE_FILE_NAME} locks from the registry are: ${directList}.`;
    },
  });

  return indirectError === null
    ? { success: true, value: params.names }
    : { success: false, error: indirectError };
};

const findOutdatedPackage = async (params: {
  name: PackageName;
  directNames: Set<PackageName>;
  manifest: ProjectManifest;
  locked: LockfileFormat2;
  // As bell update would write it; its compiler judges the newest version.
  planned: LockfileFormat2;
  passedOver: PassedOverPackage[];
  loadDocument: LoadDocument;
  now: Date;
}): Promise<BellResult<OutdatedPackage | null>> =>
{
  const lockedVersion = findRegistryVersion(findOwnEntry(params.locked.packages, params.name));

  if (lockedVersion === null)
  {
    throw new Error(
      `findReleasedNames released ${params.name}, which rattlebell.lock does not lock from the registry.`,
    );
  }

  const plannedEntry = findOwnEntry(params.planned.packages, params.name);

  // The project now takes the package from a path, so no version of the registry is newer for it.
  if (plannedEntry?.source === 'path')
  {
    return { success: true, value: null };
  }

  const document = await params.loadDocument(params.name);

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

  const releaseAgeWait = findReleaseAgeWait({
    settings: params.manifest,
    now: params.now,
    name: params.name,
    publishedAt: newest.publishedAt,
  });
  const override = findOwnEntry(params.manifest.overrides, params.name);
  const outsideOverride = override !== null && !isVersionSatisfying(newest.version, override) ? override : null;
  const compiler = params.planned.toolchain?.compiler ?? null;
  const platformRefusal = findPlatformRefusal(newest, compiler);

  return {
    success: true,
    value: {
      name: params.name,
      isDirect: params.directNames.has(params.name),
      lockedVersion: lockedVersion,
      updateVersion: findRegistryVersion(plannedEntry),
      newestVersion: newest.version,
      newestComesOfAgeAt: releaseAgeWait?.comesOfAgeAt ?? null,
      newestReleaseAgeWait: releaseAgeWait,
      newestOutsideOverride: outsideOverride,
      newestPlatformCheckState: platformRefusal?.state ?? 'accepted',
      newestPlatformRefusal: platformRefusal,
      newestCombinationRefusal: findNewestCombinationRefusal({
        name: params.name,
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

export const outdatedCommand: Command<'outdated', OutdatedResult> = {
  run: async (input, context) =>
  {
    const usage = commandCatalogue.outdated.usage;
    const names = parseReleasedNames(input.positionals, usage);

    if (!names.success)
    {
      return names;
    }

    const optionWords = input.options.direct ? ['--direct'] : [];
    const files = await loadInstalledProjectFiles(
      context.cwd,
      ['bell outdated', ...optionWords, ...input.positionals].join(' '),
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

    const directNames = new Set(listPackageNames(getDirectDependencies(project.manifest)));
    const listed: BellResult<Iterable<PackageName>> = input.options.direct
      ? findListedDirectNames({ names: names.value, lockfile: lockfile, directNames: directNames })
      : released;

    if (!listed.success)
    {
      return listed;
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
    });

    if (!plan.success)
    {
      return plan;
    }

    const found = await Promise.all([...listed.value].map((name) =>
    {
      return findOutdatedPackage({
        name: name,
        directNames: directNames,
        manifest: project.manifest,
        locked: lockfile,
        planned: plan.value.lockfile,
        passedOver: plan.value.passedOver,
        loadDocument: loadDocument,
        now: now,
      });
    }));
    const collected = collectResults(found);

    if (!collected.success)
    {
      return collected;
    }

    const packages = collected.value.filter((outdated): outdated is OutdatedPackage => outdated !== null);

    return { success: true, value: { packages: packages.toSorted(compareOutdatedPackages) } };
  },
  blocks: (result) =>
  {
    if (result.packages.length === 0)
    {
      return [buildStatus({ state: 'done', title: 'Every listed package is on its newest version' })];
    }

    const rows = result.packages.map((outdated): RichText[] =>
    {
      return [
        formatPackageDisplayName(outdated.name),
        outdated.isDirect ? 'direct' : 'indirect',
        outdated.lockedVersion,
        outdated.updateVersion ?? 'removed',
        buildNewestCell(outdated),
      ];
    });
    const isUpdateUseful = result.packages.some((outdated) => outdated.updateVersion !== outdated.lockedVersion);

    return [
      { kind: 'table', header: ['Package', 'Dependency', 'Locked', 'Update', 'Newest'], rows: rows },
      ...(isUpdateUseful ? [buildNext({ command: 'update', text: null })] : []),
    ];
  },
};
