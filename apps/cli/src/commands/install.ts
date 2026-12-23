import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedPackage, Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import path from 'node:path';
import { Readable } from 'node:stream';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import {
  findPackageEntry,
  formatPackageDisplayName,
  formatPackageDisplayNames,
  formatPackageVersionDisplayName,
  listPackageEntries,
} from '@rattlebell/contract/names';
import { memoizeLoad } from '@rattlebell/resolver/memoize-load';

import type { Command, CommandContext } from '../command.ts';
import type { CrateLinkChanges } from '../lib/links.ts';
import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { ProjectFiles, ProjectFilesPlan } from '../lib/project-files.ts';
import type { PackageStore } from '../lib/store.ts';
import type {
  AnsweredLockedVersion,
  LockedPlatformReport,
  LockedVersionReport,
  LockfileYankReport,
  UncheckedPackage,
  WaivedLockedVersion,
} from '../resolve/locked-versions.ts';
import type { LoadDocument, LocalPackage, PassedOverPackage } from '../resolve/resolve.ts';

import { startCountedActivity } from '../lib/counted-activity.ts';
import { formatCount } from '../lib/format-count.ts';
import { isLockfileFrozen } from '../lib/frozen-lockfile.ts';
import { saveCrateLinks } from '../lib/links.ts';
import { findRegistryVersion, listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { validateFrozenLockfile } from '../lib/lockfile.ts';
import { loadProjectFiles, updateProjectFiles } from '../lib/project-files.ts';
import { loadLocalPackages, loadProject } from '../lib/project.ts';
import { CRATE_LINKS_FOLDER_PATH } from '../resolve/build-plan.ts';
import { buildLockedVersionReport } from '../resolve/locked-versions.ts';
import { resolveDependencies } from '../resolve/resolve.ts';
import { formatRefusedVersions, formatVersionRefusal, isCombinationRefusal } from '../resolve/version-refusals.ts';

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
  // The names whose locked version this run changed or added; then those the command released that did not move, with
  // the combination refusals alone, since a pending or yanked version would else come up in every update.
  passedOver: PassedOverPackage[];
};

// Everything an install reads of the disk.
type InstallInputs = ProjectFiles & {
  // The manifest the command asks for, built from the one of the project.
  draft: Manifest;
  // The path dependencies of the draft, so one the command removes is not read.
  locals: Record<PackageName, LocalPackage>;
};

type InstallPlan = ProjectFilesPlan & {
  passedOver: PassedOverPackage[];
};

const TARBALL_FETCH_CONCURRENCY = 8;

const planFrozenInstall = (inputs: InstallInputs): BellResult<InstallPlan> =>
{
  const error = validateFrozenLockfile({
    lockfile: inputs.lockfile,
    rootManifest: inputs.draft,
    locals: inputs.locals,
  });

  if (error !== null)
  {
    return { success: false, error: error };
  }

  if (inputs.lockfile === null)
  {
    throw new Error('validateFrozenLockfile passed a project without a lockfile.');
  }

  return { success: true, value: { manifest: inputs.draft, lockfile: inputs.lockfile, passedOver: [] } };
};

// One loader per run of a command, so the resolution and the locked version report read each index document once.
export const buildRunDocumentLoader = (context: CommandContext): LoadDocument =>
{
  return memoizeLoad((name) =>
  {
    return context.registry.packages.getIndexDocument({ name: name });
  });
};

export const planResolvedInstall = async (params: {
  context: CommandContext;
  loadDocument: LoadDocument;
  inputs: InstallInputs;
  // The names that may move off their locks.
  released: Set<PackageName>;
}): Promise<BellResult<InstallPlan>> =>
{
  params.context.report({ kind: 'activity', label: 'Resolving dependencies', progress: null });

  const resolution = await resolveDependencies({
    root: params.inputs.draft,
    locals: params.inputs.locals,
    loadDocument: params.loadDocument,
    now: params.context.now(),
    locked: params.inputs.lockfile,
    released: params.released,
  });

  if (!resolution.success)
  {
    return resolution;
  }

  // The resolution knows only the packages; the toolchain bell toolchain install locked stays as it is.
  const lockfile: Lockfile = { ...resolution.value.lockfile };

  if (params.inputs.lockfile?.toolchain !== undefined)
  {
    lockfile.toolchain = params.inputs.lockfile.toolchain;
  }

  const previousPackages = params.inputs.lockfile?.packages ?? {};
  const isNewRegistryLock = (name: PackageName): boolean =>
  {
    const tookVersion = findRegistryVersion(findPackageEntry(lockfile.packages, name));

    return tookVersion !== null && tookVersion !== findRegistryVersion(findPackageEntry(previousPackages, name));
  };

  const passedOver = resolution.value.passedOver.flatMap((passed): PassedOverPackage[] =>
  {
    if (isNewRegistryLock(passed.name))
    {
      return [passed];
    }

    if (!params.released.has(passed.name))
    {
      return [];
    }

    const heldBack = passed.passedOver.filter((refused) => isCombinationRefusal(refused.reason));

    return heldBack.length === 0 ? [] : [{ ...passed, passedOver: heldBack }];
  });

  return {
    success: true,
    value: {
      manifest: params.inputs.draft,
      lockfile: lockfile,
      passedOver: passedOver,
    },
  };
};

// A version the store holds under another integrity counts as missing: its archive is not the one the lockfile pins.
const findMissingTarballs = async (params: {
  store: PackageStore;
  lockfile: Lockfile;
}): Promise<LockedRegistryVersion[]> =>
{
  const references = listLockedRegistryVersions(params.lockfile);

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
  tarball: LockedRegistryVersion;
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

// Each locked registry version with the index document of its package, or why that did not load.
export const loadAnsweredLockedVersions = async (params: {
  loadDocument: LoadDocument;
  lockfile: Lockfile;
}): Promise<AnsweredLockedVersion[]> =>
{
  return Promise.all(
    listLockedRegistryVersions(params.lockfile).map(async (locked): Promise<AnsweredLockedVersion> =>
    {
      return { ...locked, document: await params.loadDocument(locked.name) };
    }),
  );
};

// In a run that resolved, the memo of loadDocument holds each document already.
const loadLockedVersionReport = async (params: {
  context: CommandContext;
  loadDocument: LoadDocument;
  lockfile: Lockfile;
  root: Manifest;
}): Promise<BellResult<LockedVersionReport>> =>
{
  params.context.report({ kind: 'activity', label: 'Checking the locked versions', progress: null });

  const answered = await loadAnsweredLockedVersions({ loadDocument: params.loadDocument, lockfile: params.lockfile });

  return buildLockedVersionReport({ locked: answered, root: params.root });
};

const loadInstallInputs = async (
  projectFolderPath: string,
  buildDraft: (manifest: Manifest) => Manifest,
): Promise<BellResult<InstallInputs>> =>
{
  const files = await loadProjectFiles(projectFolderPath);

  if (!files.success)
  {
    return files;
  }

  const draft = buildDraft(files.value.project.manifest);
  const locals = await loadLocalPackages({ folderPath: projectFolderPath, manifest: draft });

  if (!locals.success)
  {
    return locals;
  }

  return { success: true, value: { ...files.value, draft: draft, locals: locals.value } };
};

type CheckedInstallPlan = InstallPlan & {
  report: LockedVersionReport;
};

type ProjectInstall = {
  // The files of the project as the install found them.
  replaced: ProjectFiles;
  result: InstallResult;
};

// Writes nothing unless the plan succeeds and its locked versions pass their report; then the record of the project,
// the files of the project, and the packages, in this order. The record comes first, so a project that links into the
// store is recorded there, also after a failure halfway.
export const installProject = async (params: {
  context: CommandContext;
  projectFolderPath: string;
  // Both run again for an edit of the project made meanwhile, so neither holds on to a manifest or a lockfile.
  buildDraft: (manifest: Manifest) => Manifest;
  planInstall: (
    inputs: InstallInputs,
    resolveInstall: (released: Set<PackageName>) => Promise<BellResult<InstallPlan>>,
  ) => Promise<BellResult<InstallPlan>>;
}): Promise<BellResult<ProjectInstall>> =>
{
  const loadDocument = buildRunDocumentLoader(params.context);

  const updated = await updateProjectFiles({
    loadInputs: () => loadInstallInputs(params.projectFolderPath, params.buildDraft),
    prepareUpdate: async (inputs): Promise<BellResult<CheckedInstallPlan>> =>
    {
      const plan = await params.planInstall(inputs, (released) =>
      {
        return planResolvedInstall({
          context: params.context,
          loadDocument: loadDocument,
          inputs: inputs,
          released: released,
        });
      });

      if (!plan.success)
      {
        return plan;
      }

      const report = await loadLockedVersionReport({
        context: params.context,
        loadDocument: loadDocument,
        lockfile: plan.value.lockfile,
        root: plan.value.manifest,
      });

      if (!report.success)
      {
        return report;
      }

      const recorded = await params.context.store.saveLinkedProject(params.projectFolderPath);

      if (!recorded.success)
      {
        return recorded;
      }

      return { success: true, value: { ...plan.value, report: report.value } };
    },
  });

  if (!updated.success)
  {
    return updated;
  }

  const { replaced, plan, lockfileChanged } = updated.value;
  const missingTarballs = await findMissingTarballs({ store: params.context.store, lockfile: plan.lockfile });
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
    lockfile: plan.lockfile,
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
      replaced: replaced,
      result: {
        packages: plan.lockfile.packages,
        lockfileChanged: lockfileChanged,
        downloaded: missingTarballs.map((tarball) => tarball.name),
        links: linked.value,
        yanks: { yanked: plan.report.yanked, unchecked: plan.report.unchecked },
        platform: { unsafe: plan.report.unsafe },
        passedOver: plan.passedOver,
      },
    },
  };
};

const formatUncheckedPackagesLine = (unchecked: UncheckedPackage[], firstError: BellError): string =>
{
  const names = formatPackageDisplayNames(unchecked.map((entry) => entry.name));

  if (unchecked.length === 1)
  {
    return `Could not check 1 package for a yank or the platform checks, because its index document did not load: ${names}. ${firstError.message}`;
  }

  return `Could not check ${unchecked.length} packages for a yank or the platform checks, because their index documents did not load: ${names}. ${firstError.message}`;
};

const formatWaivedLockedVersionLine = (waived: WaivedLockedVersion): string =>
{
  const versionText = formatPackageVersionDisplayName(waived.name, waived.version);

  if (waived.combinationRefusal !== null)
  {
    return `${versionText} stands in ${waived.list}: ${formatVersionRefusal(waived.combinationRefusal)}.`;
  }

  if (waived.platformRefusal === null)
  {
    return `The platform accepts ${versionText} now, so it no longer needs its entry in ${waived.list}.`;
  }

  return `${versionText} stands in ${waived.list}, ${formatVersionRefusal(waived.platformRefusal)}.`;
};

const formatPassedOverLine = (passed: PassedOverPackage): string =>
{
  return `Took ${formatPackageVersionDisplayName(passed.name, passed.version)}; passed over ${
    formatRefusedVersions(passed.passedOver)
  }.`;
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

  lines.push(...result.platform.unsafe.map(formatWaivedLockedVersionLine));
  lines.push(...result.passedOver.map(formatPassedOverLine));

  return lines;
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

    const isFrozen = isLockfileFrozen(input.options['frozen-lockfile'], context.env);

    const installed = await installProject({
      context: context,
      projectFolderPath: project.value.folderPath,
      buildDraft: (manifest) => manifest,
      planInstall: async (inputs, resolveInstall) =>
      {
        return isFrozen ? planFrozenInstall(inputs) : resolveInstall(new Set());
      },
    });

    return installed.success ? { success: true, value: installed.value.result } : installed;
  },
  text: formatInstallSummary,
};
