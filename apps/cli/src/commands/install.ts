import type { CompilerPin } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedPackage, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import path from 'node:path';

import { toArchiveStream } from '@rattlebell/archive/archive-stream';
import { findPackageEntry, formatPackageDisplayName, listPackageEntries } from '@rattlebell/contract/names';
import { memoizeLoad } from '@rattlebell/resolver/memoize-load';

import type { Command, CommandContext } from '../command.ts';
import type { CrateLinkChanges } from '../lib/links.ts';
import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { ProjectFiles, ProjectFilesPlan } from '../lib/project-files.ts';
import type { PackageStore } from '../lib/store.ts';
import type { OutputReader, StatusRow } from '../output/blocks.ts';
import type {
  AnsweredLockedVersion,
  LockedPlatformReport,
  LockedVersionReport,
  LockfileYankReport,
} from '../resolve/locked-versions.ts';
import type { ProjectMove } from '../resolve/project-move.ts';
import type { ReleaseAgeExclusion } from '../resolve/release-age-exclusion.ts';
import type { LoadDocument, LocalPackage, PassedOverPackage, Resolution } from '../resolve/resolve.ts';
import type { LoadToolchains } from './toolchain-entry.ts';

import { startCountedActivity } from '../lib/counted-activity.ts';
import { isLockfileFrozen } from '../lib/frozen-lockfile.ts';
import { saveCrateLinks } from '../lib/links.ts';
import { findRegistryVersion, listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { validateFrozenLockfile } from '../lib/lockfile.ts';
import { loadProjectFiles, loadProjectFilesToMove, updateProjectFiles } from '../lib/project-files.ts';
import { findProjectFolderPath, loadLocalPackages } from '../lib/project.ts';
import { buildNext, buildStatusRow } from '../output/blocks.ts';
import { formatLockfileState, listInstallBlocks } from '../output/install-report.ts';
import { buildLockedVersionReport } from '../resolve/locked-versions.ts';
import { buildReleaseAgeExclusion } from '../resolve/release-age-exclusion.ts';
import { resolveDependencies } from '../resolve/resolve.ts';
import { formatLostMacToolchain, lockToolchains } from '../resolve/toolchain-lock.ts';
import { isCombinationRefusal } from '../resolve/version-refusals.ts';
import { confirmProjectMove, findChangedMoveError, formatShortCommit } from './project-move-question.ts';
import {
  buildRunToolchainLoader,
  loadKeptMacToolchainEntry,
  loadNewestPin,
  loadProjectToolchainEntry,
} from './toolchain-entry.ts';

// What the lockfile cannot say of an install stands beside its packages: a registry package outside downloaded was
// reused from the store, and a package the links name in neither list was linked already.
export type InstallResult = {
  packages: LockfileFormat2['packages'];
  lockfileChanged: boolean;
  // The registry packages this run fetched into the store.
  downloaded: PackageName[];
  links: CrateLinkChanges;
  yanks: LockfileYankReport;
  platform: LockedPlatformReport;
  // The names whose locked version this run changed or added; then those the command released that did not move, with
  // the combination refusals alone, since a pending or yanked version would else come up in every update.
  passedOver: PassedOverPackage[];
  // null when the minimum release age left no newer proved version out, or bell found no way to take one now.
  releaseAgeExclusion: ReleaseAgeExclusion | null;
};

// What an install replaced of the files of a project from before bell 0.9.0.
type InstallMove = {
  // null when the project held no pin of that time.
  pin: { oldPin: string; newPin: CompilerPin; } | null;
  // Whether the lockfile had the format of that time, so every dependency resolved anew.
  hasReplacedLockfile: boolean;
};

export type InstallCommandResult = InstallResult & {
  move: InstallMove;
};

type InstallFiles = ProjectFiles & {
  // Left out by a load that moves no project of bell before 0.9.0 over.
  move?: ProjectMove;
};

type LoadInstallFiles = (projectFolderPath: string) => Promise<BellResult<InstallFiles>>;

// Everything an install reads of the disk.
type InstallInputs = InstallFiles & {
  // The manifest the command asks for, built from the one of the project.
  draft: ProjectManifest;
  // The path dependencies of the draft, so one the command removes is not read.
  locals: Record<PackageName, LocalPackage>;
};

type InstallPlan = ProjectFilesPlan & Pick<Resolution, 'passedOver' | 'releaseAgeHold'>;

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

  return {
    success: true,
    value: { manifest: inputs.draft, lockfile: inputs.lockfile, passedOver: [], releaseAgeHold: null },
  };
};

// One loader per run of a command, so the resolution and the locked version report read each document once.
export const buildRunDocumentLoader = (context: CommandContext): LoadDocument =>
{
  return memoizeLoad((name) =>
  {
    return context.registry.packages.getPackageDocument({ name: name });
  });
};

// The draft, with the newest pin in place of one from before bell 0.9.0.
const loadMovedDraft = async (
  inputs: InstallInputs,
  loadToolchains: LoadToolchains,
): Promise<BellResult<ProjectManifest>> =>
{
  if (inputs.move === undefined || inputs.move.oldPin === null)
  {
    return { success: true, value: inputs.draft };
  }

  const pin = await loadNewestPin(loadToolchains);

  return pin.success ? { success: true, value: { ...inputs.draft, rattle: pin.value } } : pin;
};

export const planResolvedInstall = async (params: {
  context: CommandContext;
  loadDocument: LoadDocument;
  loadToolchains: LoadToolchains;
  // The manifest the install writes, which may differ from the one of the project.
  manifest: ProjectManifest;
  lockfile: LockfileFormat2 | null;
  // The path dependencies of the manifest.
  locals: Record<PackageName, LocalPackage>;
  // The names that may move off their locks.
  released: Set<PackageName>;
}): Promise<BellResult<InstallPlan>> =>
{
  // Settled before the resolution, because its compiler judges the versions.
  const toolchain = await loadProjectToolchainEntry(params);

  if (!toolchain.success)
  {
    return toolchain;
  }

  params.context.report({ kind: 'activity', label: 'Resolving dependencies', progress: null });

  const resolution = await resolveDependencies({
    root: params.manifest,
    compiler: toolchain.value?.compiler ?? null,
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

  const macToolchain = toolchain.value === null ? null : await loadKeptMacToolchainEntry({
    compiler: toolchain.value.compiler,
    lockfile: params.lockfile,
    loadToolchains: params.loadToolchains,
  });

  if (macToolchain?.success === false)
  {
    return macToolchain;
  }

  const lockfile = lockToolchains(resolution.value.lockfile, {
    toolchain: toolchain.value,
    macToolchain: macToolchain?.value ?? null,
  });

  const previousPackages = params.lockfile?.packages ?? {};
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
      manifest: params.manifest,
      lockfile: lockfile,
      passedOver: passedOver,
      releaseAgeHold: resolution.value.releaseAgeHold,
    },
  };
};

// A version the store holds under another integrity counts as missing: its archive is not the one the lockfile pins.
const findMissingTarballs = async (params: {
  store: PackageStore;
  lockfile: LockfileFormat2;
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

  const archive = toArchiveStream({
    response: answer.value,
    archiveText: `the tarball of ${formatPackageDisplayName(params.tarball.name)}@${params.tarball.version}`,
  });

  if (!archive.success)
  {
    return archive;
  }

  const added = await params.context.store.add({
    name: params.tarball.name,
    version: params.tarball.version,
    archive: archive.value,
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
  lockfile: LockfileFormat2;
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

// Each locked registry version with the document of its package, or why that did not load.
export const loadAnsweredLockedVersions = async (params: {
  loadDocument: LoadDocument;
  lockfile: LockfileFormat2;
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
  plan: InstallPlan;
}): Promise<BellResult<LockedVersionReport>> =>
{
  params.context.report({ kind: 'activity', label: 'Checking the locked versions', progress: null });

  const answered = await loadAnsweredLockedVersions({
    loadDocument: params.loadDocument,
    lockfile: params.plan.lockfile,
  });

  return buildLockedVersionReport({
    locked: answered,
    root: params.plan.manifest,
    compiler: params.plan.lockfile.toolchain?.compiler ?? null,
  });
};

const loadInstallInputs = async (params: {
  projectFolderPath: string;
  loadFiles: LoadInstallFiles;
  buildDraft: (manifest: ProjectManifest) => ProjectManifest;
}): Promise<BellResult<InstallInputs>> =>
{
  const files = await params.loadFiles(params.projectFolderPath);

  if (!files.success)
  {
    return files;
  }

  const draft = params.buildDraft(files.value.project.manifest);
  const locals = await loadLocalPackages({ folderPath: params.projectFolderPath, manifest: draft });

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
  previous: InstallFiles;
  // The one the project holds now.
  pin: CompilerPin | null;
  result: InstallResult;
};

// Writes nothing unless the plan succeeds and its locked versions pass their report; then the record of the project,
// the files of the project, the packages, and the links, in this order. The record comes first, so a project that links
// into the store is recorded there, also after a failure halfway.
export const installProject = async (params: {
  context: CommandContext;
  projectFolderPath: string;
  // Left out, the files count as they stand, and one from before bell 0.9.0 ends the install.
  loadFiles?: LoadInstallFiles;
  // Of the run, for a command that read the toolchains before.
  loadToolchains?: LoadToolchains;
  // Both run again for an edit of the project made meanwhile, so neither holds on to a manifest or a lockfile.
  buildDraft: (manifest: ProjectManifest) => ProjectManifest;
  planInstall: (
    inputs: InstallInputs,
    resolveInstall: (released: Set<PackageName>) => Promise<BellResult<InstallPlan>>,
  ) => Promise<BellResult<InstallPlan>>;
}): Promise<BellResult<ProjectInstall>> =>
{
  const loadDocument = buildRunDocumentLoader(params.context);
  const loadToolchains = params.loadToolchains ?? buildRunToolchainLoader(params.context);

  const updated = await updateProjectFiles({
    loadInputs: () =>
    {
      return loadInstallInputs({
        projectFolderPath: params.projectFolderPath,
        loadFiles: params.loadFiles ?? loadProjectFiles,
        buildDraft: params.buildDraft,
      });
    },
    prepareUpdate: async (inputs): Promise<BellResult<CheckedInstallPlan>> =>
    {
      const plan = await params.planInstall(inputs, async (released) =>
      {
        const manifest = await loadMovedDraft(inputs, loadToolchains);

        if (!manifest.success)
        {
          return manifest;
        }

        return planResolvedInstall({
          context: params.context,
          loadDocument: loadDocument,
          loadToolchains: loadToolchains,
          manifest: manifest.value,
          lockfile: inputs.lockfile,
          locals: inputs.locals,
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
        plan: plan.value,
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

  const { previous, plan, lockfileChanged } = updated.value;
  const lostMacToolchain = formatLostMacToolchain(previous.lockfile, plan.lockfile);

  if (lostMacToolchain !== null)
  {
    params.context.report({ kind: 'notice', text: lostMacToolchain });
  }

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
      previous: previous,
      pin: plan.manifest.rattle,
      result: {
        packages: plan.lockfile.packages,
        lockfileChanged: lockfileChanged,
        downloaded: missingTarballs.map((tarball) => tarball.name),
        links: linked.value,
        yanks: { yanked: plan.report.yanked, unchecked: plan.report.unchecked },
        platform: { unsafe: plan.report.unsafe },
        passedOver: plan.passedOver,
        // Of the manifest as written, whose range can admit less than the one the resolution read.
        releaseAgeExclusion: plan.releaseAgeHold === null
          ? null
          : buildReleaseAgeExclusion(plan.manifest, plan.releaseAgeHold),
      },
    },
  };
};

const buildInstallMove = (move: ProjectMove | undefined, pin: CompilerPin | null): InstallMove =>
{
  if (move === undefined)
  {
    return { pin: null, hasReplacedLockfile: false };
  }

  return {
    pin: move.oldPin === null || pin === null ? null : { oldPin: move.oldPin, newPin: pin },
    hasReplacedLockfile: move.hasOldLockfile,
  };
};

const listPinRows = (move: InstallMove, reader: OutputReader): StatusRow[] =>
{
  if (move.pin === null)
  {
    return [];
  }

  const { newPin, oldPin } = move.pin;

  return [
    buildStatusRow({
      state: 'done',
      title: 'Compiler pin',
      detail: reader.form === 'person'
        ? `${formatShortCommit(oldPin)} → ${newPin}`
        : `moved from the commit ${oldPin} to ${newPin}, the newest release in the registry`,
    }),
  ];
};

const formatInstalledLockfileState = (result: InstallCommandResult, reader: OutputReader): string =>
{
  if (!result.move.hasReplacedLockfile)
  {
    return formatLockfileState(result.lockfileChanged);
  }

  return reader.form === 'person'
    ? 'rewritten for bell 0.9'
    : 'rewritten for bell 0.9, every dependency resolved anew';
};

// Only a person at a terminal who gave no lockfile option is asked; null for a run that moves nothing over by a yes.
const loadConfirmedMove = async (params: {
  context: CommandContext;
  projectFolderPath: string;
  lockfileOption: boolean | null;
  loadToolchains: LoadToolchains;
}): Promise<BellResult<ProjectMove | null>> =>
{
  if (params.context.askPerson === null || params.lockfileOption !== null)
  {
    return { success: true, value: null };
  }

  return confirmProjectMove({
    askPerson: params.context.askPerson,
    projectFolderPath: params.projectFolderPath,
    loadToolchains: params.loadToolchains,
  });
};

export const installCommand: Command<'install', InstallCommandResult> = {
  run: async (input, context) =>
  {
    const projectFolderPath = await findProjectFolderPath(context.cwd);

    if (!projectFolderPath.success)
    {
      return projectFolderPath;
    }

    const lockfileOption = input.options['frozen-lockfile'];
    const isFrozen = isLockfileFrozen(lockfileOption, context.env);
    const loadToolchains = buildRunToolchainLoader(context);
    const confirmed = await loadConfirmedMove({
      context: context,
      projectFolderPath: projectFolderPath.value,
      lockfileOption: lockfileOption,
      loadToolchains: loadToolchains,
    });

    if (!confirmed.success)
    {
      return confirmed;
    }

    const confirmedMove = confirmed.value;

    const installed = await installProject({
      context: context,
      projectFolderPath: projectFolderPath.value,
      // Only the flag itself or a yes replaces a file from before bell 0.9.0, never an environment without CI.
      loadFiles: lockfileOption === false || confirmedMove !== null ? loadProjectFilesToMove : loadProjectFiles,
      // The one of the question, so the install writes the pin the person read there.
      loadToolchains: loadToolchains,
      buildDraft: (manifest) => manifest,
      planInstall: async (inputs, resolveInstall) =>
      {
        const changedError = confirmedMove === null ? null : findChangedMoveError(confirmedMove, inputs.move ?? null);

        if (changedError !== null)
        {
          return { success: false, error: changedError };
        }

        return isFrozen ? planFrozenInstall(inputs) : resolveInstall(new Set());
      },
    });

    if (!installed.success)
    {
      return installed;
    }

    const { previous, pin, result } = installed.value;

    return { success: true, value: { ...result, move: buildInstallMove(previous.move, pin) } };
  },
  blocks: (result, reader) =>
  {
    return [
      ...listInstallBlocks({
        result: result,
        reader: reader,
        firstRows: listPinRows(result.move, reader),
        lockfileState: formatInstalledLockfileState(result, reader),
      }),
      buildNext({ command: 'build', text: null }),
    ];
  },
};
