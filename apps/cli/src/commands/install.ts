import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { IndexDocument } from '@rattlebell/contract/index-document';
import type { LockedPackage, Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Integrity, Version } from '@rattlebell/contract/versions';

import path from 'node:path';
import { Readable } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import {
  formatPackageDisplayName,
  formatPackageVersionDisplayName,
  listPackageEntries,
} from '@rattlebell/contract/names';

import type { Command, CommandContext } from '../command.ts';
import type { CrateLinkChanges } from '../lib/links.ts';
import type { Project } from '../lib/project.ts';
import type { PackageStore } from '../lib/store.ts';
import type {
  LockedPlatformReport,
  LockedVersionReport,
  LockfileYankReport,
  UnacceptedLockedVersion,
  UncheckedPackage,
  UnsafeLockedVersion,
} from '../resolve/locked-versions.ts';
import type { LoadDocument, LocalPackage, PassedOverPackage } from '../resolve/resolve.ts';

import { startCountedActivity } from '../lib/counted-activity.ts';
import { formatCount } from '../lib/format-count.ts';
import { isLockfileFrozen } from '../lib/frozen-lockfile.ts';
import { saveCrateLinks } from '../lib/links.ts';
import { listLockedRegistryVersions, listPackageChanges } from '../lib/locked-packages.ts';
import { loadLockfile, saveLockfile, validateFrozenLockfile } from '../lib/lockfile.ts';
import { loadLocalPackages, loadProject, saveManifest } from '../lib/project.ts';
import { CRATE_LINKS_FOLDER_PATH } from '../resolve/build-plan.ts';
import { memoizeLoadDocument } from '../resolve/load-document.ts';
import { buildLockedVersionReport } from '../resolve/locked-versions.ts';
import { formatCandidateRefusal, resolveDependencies } from '../resolve/resolve.ts';

// What the lockfile cannot say of an install stands beside its packages: a registry package outside downloaded was
// reused from the store, and a package the links name in neither list was linked already.
export type InstallResult = {
  packages: Lockfile['packages'];
  lockfileChanged: boolean;
  // The registry packages this run fetched into the store.
  downloaded: PackageName[];
  links: CrateLinkChanges;
  yanks: LockfileYankReport;
  platform: LockedPlatformReport;
  // Only the names whose locked version this run changed or added.
  passedOver: PassedOverPackage[];
};

type InstallPlan = {
  lockfile: Lockfile;
  // The lockfile on disk differs from this one, or there is none, so it must be written.
  lockfileChanged: boolean;
  passedOver: PassedOverPackage[];
};

type TarballReference = {
  name: PackageName;
  version: Version;
  integrity: Integrity;
};

const TARBALL_FETCH_CONCURRENCY = 8;

const planFrozenInstall = (params: {
  manifest: Manifest;
  locals: Record<PackageName, LocalPackage>;
  lockfile: Lockfile | null;
}): BellResult<InstallPlan> =>
{
  const error = validateFrozenLockfile({
    lockfile: params.lockfile,
    rootManifest: params.manifest,
    locals: params.locals,
  });

  if (error !== null)
  {
    return { success: false, error: error };
  }

  if (params.lockfile === null)
  {
    throw new Error('validateFrozenLockfile passed a project without a lockfile.');
  }

  return { success: true, value: { lockfile: params.lockfile, lockfileChanged: false, passedOver: [] } };
};

// One loader per run of a command, so the resolution and the locked version report read each index document once.
export const buildRunDocumentLoader = (context: CommandContext): LoadDocument =>
{
  return memoizeLoadDocument((name) =>
  {
    return context.registry.packages.getIndexDocument({ name: name });
  });
};

const planResolvedInstall = async (params: {
  context: CommandContext;
  loadDocument: LoadDocument;
  manifest: Manifest;
  locals: Record<PackageName, LocalPackage>;
  lockfile: Lockfile | null;
  released: Set<PackageName>;
}): Promise<BellResult<InstallPlan>> =>
{
  params.context.report({ kind: 'activity', label: 'Resolving dependencies', progress: null });

  const resolution = await resolveDependencies({
    root: params.manifest,
    locals: params.locals,
    loadDocument: params.loadDocument,
    now: params.context.now(),
    locked: params.lockfile,
    released: params.released,
  });

  if (!resolution.success)
  {
    return resolution;
  }

  // The resolution knows only the packages; the toolchain bell toolchain install locked stays as it is.
  const lockfile: Lockfile = { ...resolution.value.lockfile };

  if (params.lockfile?.toolchain !== undefined)
  {
    lockfile.toolchain = params.lockfile.toolchain;
  }

  const lockfileChanged = params.lockfile === null || !isDeepStrictEqual(params.lockfile, lockfile);
  const tookNames = new Set(
    listPackageChanges(params.lockfile, lockfile.packages).flatMap((change) =>
    {
      return change.kind === 'removed' ? [] : [change.name];
    }),
  );

  return {
    success: true,
    value: {
      lockfile: lockfile,
      lockfileChanged: lockfileChanged,
      passedOver: resolution.value.passedOver.filter((passed) => tookNames.has(passed.name)),
    },
  };
};

// A version the store holds under another integrity counts as missing: its archive is not the one the lockfile pins.
const findMissingTarballs = async (params: {
  store: PackageStore;
  lockfile: Lockfile;
}): Promise<TarballReference[]> =>
{
  const references: TarballReference[] = [];

  for (const [name, entry] of listPackageEntries(params.lockfile.packages))
  {
    if (entry.source === 'registry')
    {
      references.push({ name: name, version: entry.version, integrity: entry.integrity });
    }
  }

  const stored = await Promise.all(references.map((reference) =>
  {
    return params.store.has(reference);
  }));

  return references.filter((_, index) =>
  {
    return stored[index] !== true;
  });
};

const fetchTarballIntoStore = async (params: {
  context: CommandContext;
  tarball: TarballReference;
}): Promise<BellResult<null>> =>
{
  const answer = await params.context.registry.fetchTarball({
    name: params.tarball.name,
    version: params.tarball.version,
  });

  if (!answer.success)
  {
    return answer;
  }

  const body = answer.value.body;

  if (body === null)
  {
    const displayName = formatPackageDisplayName(params.tarball.name);

    return {
      success: false,
      error: {
        code: 'internal',
        message: `The registry answered the tarball of ${displayName}@${params.tarball.version} without a body.`,
        fix:
          `Run \`bell install\` again. When the registry keeps answering the tarball of ${displayName}@${params.tarball.version} without a body, report the package and the version to the maintainers of the registry.`,
      },
    };
  }

  const added = await params.context.store.add({
    name: params.tarball.name,
    version: params.tarball.version,
    archive: Readable.fromWeb(body),
    expectedIntegrity: params.tarball.integrity,
  });

  if (!added.success)
  {
    return added;
  }

  return { success: true, value: null };
};

// After the first failure no item starts; the running ones are awaited, and the first failure is the answer.
const runEachUntilFirstFailure = async <TItem>(params: {
  items: TItem[];
  concurrency: number;
  runItem: (item: TItem) => Promise<BellResult<null>>;
}): Promise<BellResult<null>> =>
{
  const pending = params.items.values();
  const outcome: { firstFailure: BellError | null; } = { firstFailure: null };

  const runWorker = async (): Promise<void> =>
  {
    for (const item of pending)
    {
      if (outcome.firstFailure !== null)
      {
        return;
      }

      const itemOutcome = await params.runItem(item);

      if (!itemOutcome.success && outcome.firstFailure === null)
      {
        outcome.firstFailure = itemOutcome.error;
      }
    }
  };

  const workerCount = Math.min(params.concurrency, params.items.length);

  await Promise.all(Array.from({ length: workerCount }, runWorker));

  if (outcome.firstFailure !== null)
  {
    return { success: false, error: outcome.firstFailure };
  }

  return { success: true, value: null };
};

const getLinkTargetFolderPath = (params: {
  name: PackageName;
  entry: LockedPackage;
  projectFolderPath: string;
  getPackageFolderPath: PackageStore['getPackageFolderPath'];
}): string =>
{
  switch (params.entry.source)
  {
    case 'registry':
    {
      return params.getPackageFolderPath({
        name: params.name,
        version: params.entry.version,
        integrity: params.entry.integrity,
      });
    }
    case 'path':
    {
      return path.resolve(params.projectFolderPath, params.entry.path);
    }
  }
};

const buildCrateLinkTargets = (params: {
  lockfile: Lockfile;
  projectFolderPath: string;
  getPackageFolderPath: PackageStore['getPackageFolderPath'];
}): Record<PackageName, string> =>
{
  const targets = listPackageEntries(params.lockfile.packages).map(([name, entry]): [PackageName, string] =>
  {
    const targetFolderPath = getLinkTargetFolderPath({
      name: name,
      entry: entry,
      projectFolderPath: params.projectFolderPath,
      getPackageFolderPath: params.getPackageFolderPath,
    });

    return [name, targetFolderPath];
  });

  return Object.fromEntries(targets);
};

const buildUnacceptedLockError = (unaccepted: UnacceptedLockedVersion[]): BellError =>
{
  const versionsText = unaccepted
    .map((locked) => `${formatPackageVersionDisplayName(locked.name, locked.version)} (${locked.state})`)
    .join(', ');
  const namesText = unaccepted.map((locked) => formatPackageDisplayName(locked.name)).join(', ');
  const movesText = unaccepted.length === 1
    ? `which moves ${namesText} to the newest version of its range the platform accepted`
    : `which moves ${namesText} each to the newest version of its range the platform accepted`;

  return {
    code: 'version-not-accepted',
    message:
      `${LOCKFILE_FILE_NAME} locks versions the platform has not accepted: ${versionsText}. A frozen install resolves nothing, so it cannot move them.`,
    fix: `Run \`bell install --no-frozen-lockfile\`, ${movesText}, and commit ${LOCKFILE_FILE_NAME}.`,
  };
};

// Before any write, so a locked version of a name the root does not waive that the platform has not accepted fails the
// install with nothing changed. A document that does not load fails no install: the report names its package as
// unchecked. In a run that resolved, the memo of loadDocument holds each document already.
const loadLockedVersionReport = async (params: {
  context: CommandContext;
  loadDocument: LoadDocument;
  lockfile: Lockfile;
  unsafeDependencies: Manifest['unsafeDependencies'];
}): Promise<BellResult<LockedVersionReport>> =>
{
  params.context.report({ kind: 'activity', label: 'Checking the locked versions', progress: null });

  const documents = await Promise.all(
    listLockedRegistryVersions(params.lockfile).map(async (locked): Promise<
      [PackageName, BellResult<IndexDocument>]
    > =>
    {
      return [locked.name, await params.loadDocument(locked.name)];
    }),
  );
  const report = buildLockedVersionReport({
    lockfile: params.lockfile,
    documents: new Map(documents),
    unsafeDependencies: params.unsafeDependencies,
  });

  if (report.unaccepted.length > 0)
  {
    return { success: false, error: buildUnacceptedLockError(report.unaccepted) };
  }

  return { success: true, value: report };
};

const applyInstallPlan = async (params: {
  context: CommandContext;
  projectFolderPath: string;
  plan: InstallPlan;
  report: LockedVersionReport;
}): Promise<BellResult<InstallResult>> =>
{
  if (params.plan.lockfileChanged)
  {
    const saved = await saveLockfile({ projectFolderPath: params.projectFolderPath, lockfile: params.plan.lockfile });

    if (!saved.success)
    {
      return saved;
    }
  }

  const missingTarballs = await findMissingTarballs({ store: params.context.store, lockfile: params.plan.lockfile });
  const countDownloadedTarball = startCountedActivity({
    report: params.context.report,
    label: 'Downloading',
    total: missingTarballs.length,
  });

  const fetched = await runEachUntilFirstFailure({
    items: missingTarballs,
    concurrency: TARBALL_FETCH_CONCURRENCY,
    runItem: async (tarball) =>
    {
      const added = await fetchTarballIntoStore({ context: params.context, tarball: tarball });

      if (added.success)
      {
        countDownloadedTarball();
      }

      return added;
    },
  });

  if (!fetched.success)
  {
    return fetched;
  }

  params.context.report({ kind: 'activity', label: 'Linking packages', progress: null });

  const targetFolderPaths = buildCrateLinkTargets({
    lockfile: params.plan.lockfile,
    projectFolderPath: params.projectFolderPath,
    getPackageFolderPath: params.context.store.getPackageFolderPath,
  });
  const linked = await saveCrateLinks({
    projectFolderPath: params.projectFolderPath,
    targetFolderPaths: targetFolderPaths,
  });

  if (!linked.success)
  {
    return linked;
  }

  return {
    success: true,
    value: {
      packages: params.plan.lockfile.packages,
      lockfileChanged: params.plan.lockfileChanged,
      downloaded: missingTarballs.map((tarball) => tarball.name),
      links: linked.value,
      yanks: { yanked: params.report.yanked, unchecked: params.report.unchecked },
      platform: { unsafe: params.report.unsafe, notCheckedByPlatform: params.report.notCheckedByPlatform },
      passedOver: params.plan.passedOver,
    },
  };
};

const formatUncheckedPackagesLine = (unchecked: UncheckedPackage[], firstError: BellError): string =>
{
  const names = unchecked.map((entry) =>
  {
    return formatPackageDisplayName(entry.name);
  }).join(', ');

  if (unchecked.length === 1)
  {
    return `Could not check 1 package for a yank or the platform checks, because its index document did not load: ${names}. ${firstError.message}`;
  }

  return `Could not check ${unchecked.length} packages for a yank or the platform checks, because their index documents did not load: ${names}. ${firstError.message}`;
};

const formatUnsafeLockedVersionLine = (unsafe: UnsafeLockedVersion): string =>
{
  const versionText = formatPackageVersionDisplayName(unsafe.name, unsafe.version);

  if (unsafe.state === 'accepted')
  {
    return `The platform accepts ${versionText} now, so it no longer needs its entry in unsafeDependencies.`;
  }

  return `${versionText} stands in unsafeDependencies: the platform has not accepted it (${unsafe.state}).`;
};

const formatNotCheckedByPlatformLine = (names: PackageName[]): string =>
{
  const namesText = names.map(formatPackageDisplayName).join(', ');

  if (names.length === 1)
  {
    return `The registry does not run the platform checks for 1 package yet, so bell held none of its versions back: ${namesText}.`;
  }

  return `The registry does not run the platform checks for ${names.length} packages yet, so bell held none of their versions back: ${namesText}.`;
};

const formatPassedOverLine = (passed: PassedOverPackage): string =>
{
  const versionsText = passed.passedOver
    .map((version) => `${version.version} ${formatCandidateRefusal(version.reason)}`)
    .join(', ');

  return `Took ${formatPackageVersionDisplayName(passed.name, passed.version)}; passed over ${versionsText}.`;
};

// The lines of the locked versions against their documents and of the versions the resolution passed over, which every
// install and bell update end their text with.
export const formatInstallReportLines = (result: Pick<InstallResult, 'yanks' | 'platform' | 'passedOver'>): string[] =>
{
  const lines = result.yanks.yanked.map((yanked) =>
  {
    const displayName = formatPackageDisplayName(yanked.name);

    return `${displayName} ${yanked.version} is yanked. It stays installed from ${LOCKFILE_FILE_NAME}, but a new resolution does not take it. Message of the yank: ${yanked.yank.message}`;
  });
  const firstUnchecked = result.yanks.unchecked[0];

  if (firstUnchecked !== undefined)
  {
    lines.push(formatUncheckedPackagesLine(result.yanks.unchecked, firstUnchecked.error));
  }

  lines.push(...result.platform.unsafe.map(formatUnsafeLockedVersionLine));

  if (result.platform.notCheckedByPlatform.length > 0)
  {
    lines.push(formatNotCheckedByPlatformLine(result.platform.notCheckedByPlatform));
  }

  lines.push(...result.passedOver.map(formatPassedOverLine));

  return lines;
};

// Writes nothing unless the draft resolves; then the record of the project, the settled manifest, the lockfile,
// and the packages, in this order.
export const installChangedManifest = async (params: {
  context: CommandContext;
  project: Project;
  draftManifest: Manifest;
  settleManifest: (resolution: Lockfile) => Manifest;
}): Promise<BellResult<InstallResult>> =>
{
  const draftProject: Project = { folderPath: params.project.folderPath, manifest: params.draftManifest };
  const locals = await loadLocalPackages(draftProject);

  if (!locals.success)
  {
    return locals;
  }

  const lockfile = await loadLockfile(draftProject.folderPath);

  if (!lockfile.success)
  {
    return lockfile;
  }

  const loadDocument = buildRunDocumentLoader(params.context);
  const plan = await planResolvedInstall({
    context: params.context,
    loadDocument: loadDocument,
    manifest: params.draftManifest,
    locals: locals.value,
    lockfile: lockfile.value,
    released: new Set(),
  });

  if (!plan.success)
  {
    return plan;
  }

  const report = await loadLockedVersionReport({
    context: params.context,
    loadDocument: loadDocument,
    lockfile: plan.value.lockfile,
    unsafeDependencies: params.draftManifest.unsafeDependencies,
  });

  if (!report.success)
  {
    return report;
  }

  // Before any write, so a project that links into the store is recorded there, also after a failure halfway.
  const recorded = await params.context.store.saveLinkedProject(draftProject.folderPath);

  if (!recorded.success)
  {
    return recorded;
  }

  const savedManifest = await saveManifest({
    folderPath: draftProject.folderPath,
    manifest: params.settleManifest(plan.value.lockfile),
  });

  if (!savedManifest.success)
  {
    return savedManifest;
  }

  return applyInstallPlan({
    context: params.context,
    projectFolderPath: draftProject.folderPath,
    plan: plan.value,
    report: report.value,
  });
};

// What the project locks when the released names may move off their locks; writes nothing.
export const planReleasedLocks = async (params: {
  context: CommandContext;
  loadDocument: LoadDocument;
  project: Project;
  lockfile: Lockfile | null;
  released: Set<PackageName>;
}): Promise<BellResult<InstallPlan>> =>
{
  const locals = await loadLocalPackages(params.project);

  if (!locals.success)
  {
    return locals;
  }

  return planResolvedInstall({
    context: params.context,
    loadDocument: params.loadDocument,
    manifest: params.project.manifest,
    locals: locals.value,
    lockfile: params.lockfile,
    released: params.released,
  });
};

// Writes nothing unless the resolution with the released names succeeds; then the record of the project, the lockfile,
// and the packages, in this order.
export const installReleasedLocks = async (params: {
  context: CommandContext;
  project: Project;
  lockfile: Lockfile | null;
  released: Set<PackageName>;
}): Promise<BellResult<InstallResult>> =>
{
  const loadDocument = buildRunDocumentLoader(params.context);
  const plan = await planReleasedLocks({
    context: params.context,
    loadDocument: loadDocument,
    project: params.project,
    lockfile: params.lockfile,
    released: params.released,
  });

  if (!plan.success)
  {
    return plan;
  }

  const report = await loadLockedVersionReport({
    context: params.context,
    loadDocument: loadDocument,
    lockfile: plan.value.lockfile,
    unsafeDependencies: params.project.manifest.unsafeDependencies,
  });

  if (!report.success)
  {
    return report;
  }

  // Before any write, so a project that links into the store is recorded there, also after a failure halfway.
  const recorded = await params.context.store.saveLinkedProject(params.project.folderPath);

  if (!recorded.success)
  {
    return recorded;
  }

  return applyInstallPlan({
    context: params.context,
    projectFolderPath: params.project.folderPath,
    plan: plan.value,
    report: report.value,
  });
};

export const formatLockfileLine = (lockfileChanged: boolean): string =>
{
  return lockfileChanged ? `Wrote ${LOCKFILE_FILE_NAME}.` : `${LOCKFILE_FILE_NAME} is unchanged.`;
};

const formatNonzeroCounts = (counts: { count: number; text: string; }[]): string =>
{
  return counts
    .filter((entry) => entry.count > 0)
    .map((entry) => `${entry.count} ${entry.text}`)
    .join(', ');
};

// The lines a human reads for an install, which bell add and bell remove end their text with.
export const formatInstallSummary = (result: InstallResult): string =>
{
  const lockedPackages = listPackageEntries(result.packages);
  const packageCount = lockedPackages.length;
  const pathCount = lockedPackages.filter(([, entry]) => entry.source === 'path').length;
  const changedLinkCount = result.links.added.length + result.links.replaced.length;
  const origins = formatNonzeroCounts([
    { count: result.downloaded.length, text: 'downloaded' },
    { count: packageCount - pathCount - result.downloaded.length, text: 'reused from the store' },
    { count: pathCount, text: 'from a local path' },
  ]);
  const links = formatNonzeroCounts([
    { count: result.links.added.length, text: 'added' },
    { count: result.links.replaced.length, text: 'replaced' },
    { count: packageCount - changedLinkCount, text: 'already in place' },
    { count: result.links.removed.length, text: 'removed' },
  ]);
  const downloadedLines = lockedPackages.flatMap(([name, entry]) =>
  {
    if (entry.source !== 'registry' || !result.downloaded.includes(name))
    {
      return [];
    }

    return [`  downloaded ${formatPackageVersionDisplayName(name, entry.version)}`];
  });
  const lines = [
    `Installed ${formatCount(packageCount, 'package', 'packages')}${origins === '' ? '' : `: ${origins}`}.`,
    ...downloadedLines,
  ];

  if (links !== '')
  {
    lines.push(`Links in ${CRATE_LINKS_FOLDER_PATH}: ${links}.`);
  }

  lines.push(formatLockfileLine(result.lockfileChanged), ...formatInstallReportLines(result));

  return lines.join('\n');
};

export const installCommand: Command<'install', InstallResult> = {
  run: async (input, context) =>
  {
    const project = await loadProject(context.cwd);

    if (!project.success)
    {
      return project;
    }

    const locals = await loadLocalPackages(project.value);

    if (!locals.success)
    {
      return locals;
    }

    const lockfile = await loadLockfile(project.value.folderPath);

    if (!lockfile.success)
    {
      return lockfile;
    }

    const loadDocument = buildRunDocumentLoader(context);
    const planParams = { manifest: project.value.manifest, locals: locals.value, lockfile: lockfile.value };
    const plan = isLockfileFrozen(input.options['frozen-lockfile'], context.env)
      ? planFrozenInstall(planParams)
      : await planResolvedInstall({ context: context, loadDocument: loadDocument, ...planParams, released: new Set() });

    if (!plan.success)
    {
      return plan;
    }

    const report = await loadLockedVersionReport({
      context: context,
      loadDocument: loadDocument,
      lockfile: plan.value.lockfile,
      unsafeDependencies: project.value.manifest.unsafeDependencies,
    });

    if (!report.success)
    {
      return report;
    }

    // Before any write, so a project that links into the store is recorded there, also after a failure halfway.
    const recorded = await context.store.saveLinkedProject(project.value.folderPath);

    if (!recorded.success)
    {
      return recorded;
    }

    return applyInstallPlan({
      context: context,
      projectFolderPath: project.value.folderPath,
      plan: plan.value,
      report: report.value,
    });
  },
  text: formatInstallSummary,
};
