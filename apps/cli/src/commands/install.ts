import type { CompilerIdentity, CompilerPin } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { CandidateContext, YoungVersionRule } from '@rattlebell/resolver/version-refusals';

import { isDeepStrictEqual } from 'node:util';

import { formatShortCommit } from '@rattlebell/contract/compilers';
import { findOwnEntry } from '@rattlebell/contract/names';
import { memoizeLoad } from '@rattlebell/resolver/memoize-load';
import { hideNoVersion, isCombinationRefusal } from '@rattlebell/resolver/version-refusals';

import type { Command, CommandContext } from '../command.ts';
import type { CrateLinkChanges } from '../lib/links.ts';
import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { ProjectFiles, ProjectFilesPlan } from '../lib/project-files.ts';
import type { OutputReader, StatusRow } from '../output/blocks.ts';
import type { AnsweredLockedVersion, LockedVersionReport } from '../resolve/locked-versions.ts';
import type { ProjectMove } from '../resolve/project-move.ts';
import type { ReleaseAgeExclusion } from '../resolve/release-age-exclusion.ts';
import type { LoadDocument, LocalPackage, PassedOverPackage, Resolution, WaitingFix } from '../resolve/resolve.ts';
import type { LoadToolchains } from '../resolve/toolchain-lock.ts';

import { isLockfileFrozen } from '../lib/frozen-lockfile.ts';
import { buildTargetFolderPaths, saveCrateLinks } from '../lib/links.ts';
import { findRegistryVersion, listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { validateFrozenLockfile } from '../lib/lockfile.ts';
import {
  buildNotStoredError,
  collectMissingDocuments,
  findNotStoredError,
  formatDocumentText,
  nameEachMissingDocument,
  TOOLCHAIN_LIST_TEXT,
} from '../lib/offline.ts';
import { downloadMissingTarballs, findMissingTarballTexts } from '../lib/package-downloads.ts';
import {
  loadProjectFiles,
  loadProjectFilesForInstall,
  updateProjectFilesAndThen,
  wouldChangeLockfile,
} from '../lib/project-files.ts';
import { findProjectFolderPath, loadLocalPackages } from '../lib/project.ts';
import { findRegistryOption } from '../lib/registry.ts';
import { buildNext, buildStatusRow } from '../output/blocks.ts';
import { formatLockfileState, listInstallBlocks } from '../output/install-report.ts';
import { buildLockedVersionReport, listUnansweredPackages } from '../resolve/locked-versions.ts';
import { buildReleaseAgeExclusion } from '../resolve/release-age-exclusion.ts';
import { loadNeededReleaseAgeExclusions, resolveDependencies } from '../resolve/resolve.ts';
import { formatLostMacToolchain, lockToolchains } from '../resolve/toolchain-lock.ts';
import { confirmProjectMove, findChangedMoveError } from './project-move-question.ts';
import {
  buildRunToolchainLoader,
  loadKeptMacToolchainEntry,
  loadNewestPin,
  loadProjectToolchainEntry,
} from './toolchain-entry.ts';

// What an install reports beside its packages.
export type InstallReport = LockedVersionReport & {
  // The names whose locked version this run changed or added; then those the command released that did not move, with
  // the combination refusals alone, since a pending or yanked version would else come up in every update.
  passedOver: PassedOverPackage[];
  // null when the minimum release age left no newer proved version out, or bell found no way to take one now.
  releaseAgeExclusion: ReleaseAgeExclusion | null;
  // Of the names whose locked version this run changed, added, or was asked to move.
  waitingFixes: WaitingFix[];
};

export type BroughtPackages = {
  packages: LockfileFormat2['packages'];
  // The registry packages this run fetched into the store.
  downloaded: PackageName[];
};

// What the lockfile cannot say of an install stands beside its packages: a registry package outside downloaded was
// reused from the store, and a package the links name in neither list was linked already.
export type InstallResult = InstallReport & BroughtPackages & {
  lockfileChanged: boolean;
  links: CrateLinkChanges;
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

export type InstallPlan = ProjectFilesPlan & Pick<Resolution, 'passedOver' | 'releaseAgeHold' | 'waitingFixes'>;

// A frozen install runs no search, so its plan is none of these.
export type ResolvedInstallPlan = InstallPlan & Pick<Resolution, 'requirements'>;

export const planFrozenInstall = (inputs: InstallInputs): BellResult<InstallPlan> =>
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
    value: {
      manifest: inputs.draft,
      lockfile: inputs.lockfile,
      passedOver: [],
      releaseAgeHold: null,
      waitingFixes: [],
    },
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

type YoungVersionPlan = {
  manifest: ProjectManifest;
  released: Set<PackageName>;
  young: YoungVersionRule;
};

// Under take, the resolution runs as for a person who wrote the entries by hand, so the manifest alone lets the graph
// stand in a later install. A name that needs no young version stays at its lock, so the option is no update.
const planYoungVersions = async (
  params: YoungVersionPlan & {
    compiler: CompilerIdentity | null;
    locals: Record<PackageName, LocalPackage>;
    loadDocument: LoadDocument;
    now: Date;
    lockfile: LockfileFormat2 | null;
    registry: string | null;
  },
): Promise<BellResult<YoungVersionPlan>> =>
{
  switch (params.young.kind)
  {
    case 'wait':
    case 'offer':
      return {
        success: true,
        value: { manifest: params.manifest, released: params.released, young: params.young },
      };
    case 'take':
    {
      const needed = await loadNeededReleaseAgeExclusions({
        root: params.manifest,
        compiler: params.compiler,
        locals: params.locals,
        loadDocument: params.loadDocument,
        now: params.now,
        locked: params.lockfile,
        released: params.released,
        registry: params.registry,
      });

      if (!needed.success)
      {
        return needed;
      }

      return {
        success: true,
        value: {
          manifest: {
            ...params.manifest,
            minimumReleaseAgeExclude: [...params.manifest.minimumReleaseAgeExclude, ...needed.value.entries],
          },
          released: needed.value.releasedNames,
          young: { kind: 'wait' },
        },
      };
    }
  }
};

// A resolution beside the manifest and the released names it ran with.
type PlannedResolution = Resolution & Pick<YoungVersionPlan, 'manifest' | 'released'>;

export const planResolvedInstall = async (params: {
  context: CommandContext;
  loadDocument: LoadDocument;
  loadToolchains: LoadToolchains;
  // The one the install writes, which may differ from the one of the project; take adds its entries to it.
  manifest: ProjectManifest;
  lockfile: LockfileFormat2 | null;
  // The path dependencies of the manifest.
  locals: Record<PackageName, LocalPackage>;
  // The names that may move off their locks, under take only those of them that need a young version.
  released: Set<PackageName>;
  young: YoungVersionRule;
  isVersionHidden: CandidateContext['isVersionHidden'];
}): Promise<BellResult<ResolvedInstallPlan>> =>
{
  // Settled before the resolution, because its compiler judges the versions.
  const toolchain = await loadProjectToolchainEntry(params);

  if (!toolchain.success && toolchain.error.code !== 'not-stored')
  {
    return toolchain;
  }

  params.context.report({ kind: 'activity', label: 'Resolving dependencies', progress: null });

  const compiler = toolchain.success ? toolchain.value?.compiler ?? null : null;
  const now = params.context.now();
  const registry = findRegistryOption(params.context);
  const resolve = async (loadDocument: LoadDocument): Promise<BellResult<PlannedResolution>> =>
  {
    const planned = await planYoungVersions({
      manifest: params.manifest,
      released: params.released,
      young: params.young,
      compiler: compiler,
      locals: params.locals,
      loadDocument: loadDocument,
      now: now,
      lockfile: params.lockfile,
      registry: registry,
    });

    if (!planned.success)
    {
      return planned;
    }

    const { manifest, released, young } = planned.value;
    const resolution = await resolveDependencies({
      root: manifest,
      compiler: compiler,
      locals: params.locals,
      loadDocument: loadDocument,
      readAhead: params.context.offline === null,
      now: now,
      young: young,
      locked: params.lockfile,
      released: released,
      registry: registry,
      isVersionHidden: params.isVersionHidden,
    });

    return resolution.success
      ? { success: true, value: { ...resolution.value, manifest: manifest, released: released } }
      : resolution;
  };

  if (!toolchain.success)
  {
    // Its outcome does not count, because the compiler that judges the versions is unknown.
    const { missingTexts } = await collectMissingDocuments(params.loadDocument, resolve);

    return { success: false, error: buildNotStoredError([TOOLCHAIN_LIST_TEXT, ...missingTexts]) };
  }

  const resolution = await nameEachMissingDocument(params.loadDocument, resolve);

  if (!resolution.success)
  {
    return resolution;
  }

  const { manifest, released } = resolution.value;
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
    const tookVersion = findRegistryVersion(findOwnEntry(lockfile.packages, name));

    return tookVersion !== null && tookVersion !== findRegistryVersion(findOwnEntry(previousPackages, name));
  };

  const passedOver = resolution.value.passedOver.flatMap((passed): PassedOverPackage[] =>
  {
    if (isNewRegistryLock(passed.name))
    {
      return [passed];
    }

    if (!released.has(passed.name))
    {
      return [];
    }

    const heldBack = passed.passedOver.filter((refused) => isCombinationRefusal(refused.reason));

    return heldBack.length === 0 ? [] : [{ ...passed, passedOver: heldBack }];
  });

  return {
    success: true,
    value: {
      manifest: manifest,
      lockfile: lockfile,
      requirements: resolution.value.requirements,
      passedOver: passedOver,
      releaseAgeHold: resolution.value.releaseAgeHold,
      waitingFixes: resolution.value.waitingFixes,
    },
  };
};

// Each version with the document of its package, or why that did not load.
export const loadAnsweredLockedVersions = async (params: {
  loadDocument: LoadDocument;
  versions: LockedRegistryVersion[];
}): Promise<AnsweredLockedVersion[]> =>
{
  return Promise.all(
    params.versions.map(async (locked): Promise<AnsweredLockedVersion> =>
    {
      return { ...locked, document: await params.loadDocument(locked.name) };
    }),
  );
};

type CheckedLockedVersions = {
  answered: AnsweredLockedVersion[];
  // Its failure ends an install.
  report: BellResult<LockedVersionReport>;
};

// In a run that resolved, the memo of loadDocument holds each document already.
const loadCheckedLockedVersions = async (params: {
  context: CommandContext;
  loadDocument: LoadDocument;
  plan: ProjectFilesPlan;
}): Promise<CheckedLockedVersions> =>
{
  params.context.report({ kind: 'activity', label: 'Checking the locked versions', progress: null });

  const answered = await loadAnsweredLockedVersions({
    loadDocument: params.loadDocument,
    versions: listLockedRegistryVersions(params.plan.lockfile),
  });

  return {
    answered: answered,
    report: buildLockedVersionReport({
      locked: answered,
      root: params.plan.manifest,
      lockfile: params.plan.lockfile,
      now: params.context.now(),
      registry: findRegistryOption(params.context),
    }),
  };
};

// The report of an install that may go on. Offline the store must hold every piece of the plan by now, and a version
// that is held back comes before a tarball that is absent, because no download mends it.
const validateLockedVersions = async (params: {
  context: CommandContext;
  plan: InstallPlan;
  checked: CheckedLockedVersions;
}): Promise<BellResult<LockedVersionReport>> =>
{
  if (params.context.offline === null)
  {
    return params.checked.report;
  }

  const documentTexts = listUnansweredPackages({ root: params.plan.manifest, locked: params.checked.answered })
    .filter((unanswered) => unanswered.error.code === 'not-stored')
    .map((unanswered) => formatDocumentText(unanswered.name));

  if (!params.checked.report.success && documentTexts.length === 0)
  {
    return params.checked.report;
  }

  const tarballTexts = await findMissingTarballTexts(params.context.store, params.checked.answered);
  const missingError = findNotStoredError([...documentTexts, ...tarballTexts]);

  return missingError === null ? params.checked.report : { success: false, error: missingError };
};

const loadInstallInputs = async (params: {
  projectFolderPath: string;
  loadFiles: LoadInstallFiles;
  buildDraft: (manifest: ProjectManifest, lockfile: LockfileFormat2 | null) => ProjectManifest;
}): Promise<BellResult<InstallInputs>> =>
{
  const files = await params.loadFiles(params.projectFolderPath);

  if (!files.success)
  {
    return files;
  }

  const draft = params.buildDraft(files.value.project.manifest, files.value.lockfile);
  const locals = await loadLocalPackages({ folderPath: params.projectFolderPath, manifest: draft });

  if (!locals.success)
  {
    return locals;
  }

  return { success: true, value: { ...files.value, draft: draft, locals: locals.value } };
};

export type FrozenInstall = CheckedLockedVersions & Pick<InstallInputs, 'locals'> & {
  plan: ProjectFilesPlan;
};

// What a frozen install takes and judges, for a command that writes no file of the project.
export const loadFrozenInstall = async (params: {
  context: CommandContext;
  projectFolderPath: string;
  loadDocument: LoadDocument;
}): Promise<BellResult<FrozenInstall>> =>
{
  const inputs = await loadInstallInputs({
    projectFolderPath: params.projectFolderPath,
    loadFiles: loadProjectFiles,
    buildDraft: (manifest) => manifest,
  });

  if (!inputs.success)
  {
    return inputs;
  }

  const plan = planFrozenInstall(inputs.value);

  if (!plan.success)
  {
    return plan;
  }

  const checked = await loadCheckedLockedVersions({
    context: params.context,
    loadDocument: params.loadDocument,
    plan: plan.value,
  });

  return { success: true, value: { ...checked, plan: plan.value, locals: inputs.value.locals } };
};

export type ProjectInstall<TPlan extends InstallPlan = InstallPlan> = {
  // The files of the project as the install found them.
  previous: InstallFiles;
  // Its manifest and its lockfile are the ones the project holds now.
  plan: TPlan;
  result: InstallResult;
  // The part of the result for a command whose own result leaves the packages out.
  report: InstallReport;
};

export type ResolveInstall = (params: {
  // The names that may move off their locks.
  released: Set<PackageName>;
  young: YoungVersionRule;
  // The versions the resolution leaves out. The check of the locked versions still finds them.
  isVersionHidden?: CandidateContext['isVersionHidden'];
  // Resolved in place of the draft and the lockfile of the inputs, whose path dependencies its manifest keeps.
  project?: { manifest: ProjectManifest; lockfile: LockfileFormat2; };
}) => Promise<BellResult<ResolvedInstallPlan>>;

// The plan can carry what its caller hangs on it.
export type InstallParams<TPlan extends InstallPlan = InstallPlan> = {
  context: CommandContext;
  projectFolderPath: string;
  // Left out, the files count as they stand, and one from before bell 0.9.0 ends the install.
  loadFiles?: LoadInstallFiles;
  // Each of the run, for a command that read documents or the toolchains before.
  loadDocument?: LoadDocument;
  loadToolchains?: LoadToolchains;
  // Both run again for an edit of the project made meanwhile, so neither holds on to a manifest or a lockfile.
  buildDraft: (manifest: ProjectManifest, lockfile: LockfileFormat2 | null) => ProjectManifest;
  planInstall: (inputs: InstallInputs, resolveInstall: ResolveInstall) => Promise<BellResult<TPlan>>;
};

type InstallPlanner<TPlan extends InstallPlan> = {
  loadDocument: LoadDocument;
  loadInputs: () => Promise<BellResult<InstallInputs>>;
  prepare: (inputs: InstallInputs) => Promise<BellResult<{ plan: TPlan; checked: CheckedLockedVersions; }>>;
};

// A preview and a write make the same decisions. When a project changes during an install, only the loaders
// survive to the next attempt.
const createInstallPlanner = <TPlan extends InstallPlan>(params: InstallParams<TPlan>): InstallPlanner<TPlan> =>
{
  const loadDocument = params.loadDocument ?? buildRunDocumentLoader(params.context);
  const loadToolchains = params.loadToolchains ?? buildRunToolchainLoader(params.context);

  return {
    loadDocument: loadDocument,
    loadInputs: () =>
    {
      return loadInstallInputs({
        projectFolderPath: params.projectFolderPath,
        loadFiles: params.loadFiles ?? loadProjectFiles,
        buildDraft: params.buildDraft,
      });
    },
    prepare: async (inputs) =>
    {
      const plan = await params.planInstall(inputs, async (resolveParams) =>
      {
        const resolvedInputs: InstallInputs = resolveParams.project === undefined
          ? inputs
          : { ...inputs, draft: resolveParams.project.manifest, lockfile: resolveParams.project.lockfile };
        const manifest = await loadMovedDraft(resolvedInputs, loadToolchains);

        if (!manifest.success)
        {
          return manifest;
        }

        return planResolvedInstall({
          context: params.context,
          loadDocument: loadDocument,
          loadToolchains: loadToolchains,
          manifest: manifest.value,
          lockfile: resolvedInputs.lockfile,
          locals: resolvedInputs.locals,
          released: resolveParams.released,
          young: resolveParams.young,
          isVersionHidden: resolveParams.isVersionHidden ?? hideNoVersion,
        });
      });

      if (!plan.success)
      {
        return plan;
      }

      const checked = await loadCheckedLockedVersions({
        context: params.context,
        loadDocument: loadDocument,
        plan: plan.value,
      });

      return { success: true, value: { plan: plan.value, checked: checked } };
    },
  };
};

const buildInstallReport = (params: {
  context: CommandContext;
  plan: InstallPlan;
  lockedVersions: LockedVersionReport;
}): InstallReport =>
{
  return {
    ...params.lockedVersions,
    passedOver: params.plan.passedOver,
    // Of the final manifest, whose range can admit less than the one the resolution read.
    releaseAgeExclusion: params.plan.releaseAgeHold === null
      ? null
      : buildReleaseAgeExclusion({
        manifest: params.plan.manifest,
        hold: params.plan.releaseAgeHold,
        registry: findRegistryOption(params.context),
      }),
    waitingFixes: params.plan.waitingFixes,
  };
};

type ProjectPreview<TPlan extends InstallPlan> = Omit<ProjectInstall<TPlan>, 'result'> & {
  wouldChangeLockfile: boolean;
};

// Even offline, a preview needs the documents alone. Stop before checking for archives or recording the project.
export const previewProjectInstall = async <TPlan extends InstallPlan>(
  params: InstallParams<TPlan>,
): Promise<BellResult<ProjectPreview<TPlan>>> =>
{
  const planner = createInstallPlanner(params);
  const inputs = await planner.loadInputs();

  if (!inputs.success)
  {
    return inputs;
  }

  const prepared = await planner.prepare(inputs.value);

  if (!prepared.success)
  {
    return prepared;
  }

  const { plan, checked } = prepared.value;

  if (!checked.report.success)
  {
    return checked.report;
  }

  return {
    success: true,
    value: {
      previous: inputs.value,
      plan: plan,
      wouldChangeLockfile: wouldChangeLockfile(inputs.value, plan.lockfile),
      report: buildInstallReport({ context: params.context, plan: plan, lockedVersions: checked.report.value }),
    },
  };
};

// An install whose packages stand in the store, before it writes a file of the project.
export type PlannedChange<TPlan extends ProjectFilesPlan = ProjectFilesPlan> = {
  previous: InstallFiles;
  plan: TPlan;
  // The path dependencies of the plan.
  locals: InstallInputs['locals'];
  // Of the run, so a review reads no document a second time.
  loadDocument: LoadDocument;
};

// What an install writes, beside what it says of it.
type PreparedInstall<TPlan extends InstallPlan, TReview> = TPlan & {
  lockedVersions: LockedVersionReport;
  review: TReview;
};

// Writes nothing unless the plan succeeds and its locked versions pass their report; then the record of the project,
// the packages, the files of the project, and the links, in this order. So a failed download leaves both files as they
// were, and a project that links into the store is recorded there, also after a failure halfway. The review stands
// between the packages and the files, and runs again for an edit made meanwhile. One that fails ends the install before
// it writes a file of the project, also after such an edit.
export const installReviewedProject = async <TPlan extends InstallPlan, TReview>(
  params: InstallParams<TPlan> & {
    reviewChange: (change: PlannedChange<TPlan>) => Promise<BellResult<TReview>>;
  },
): Promise<BellResult<ProjectInstall<TPlan> & { review: TReview; }>> =>
{
  // Kept over every preparation: a review fails for Ctrl-C, and trying again after an edit would run past it.
  let reviewError: BellError | null = null;
  const planner = createInstallPlanner(params);
  // Over every preparation, since a later one finds in the store what an earlier one brought there.
  const downloadedVersions: LockedRegistryVersion[] = [];

  const updated = await updateProjectFilesAndThen({
    loadInputs: planner.loadInputs,
    prepareUpdate: async (inputs): Promise<BellResult<PreparedInstall<TPlan, TReview>>> =>
    {
      if (reviewError !== null)
      {
        return { success: false, error: reviewError };
      }

      const prepared = await planner.prepare(inputs);

      if (!prepared.success)
      {
        return prepared;
      }

      const { plan, checked } = prepared.value;
      const report = await validateLockedVersions({ context: params.context, plan: plan, checked: checked });

      if (!report.success)
      {
        return report;
      }

      const recorded = await params.context.store.saveLinkedProject(params.projectFolderPath);

      if (!recorded.success)
      {
        return recorded;
      }

      const downloaded = await downloadMissingTarballs({
        context: params.context,
        versions: listLockedRegistryVersions(plan.lockfile),
      });

      if (!downloaded.success)
      {
        return downloaded;
      }

      downloadedVersions.push(...downloaded.value);

      const review = await params.reviewChange({
        previous: inputs,
        plan: plan,
        locals: inputs.locals,
        loadDocument: planner.loadDocument,
      });

      if (!review.success)
      {
        reviewError = review.error;

        return review;
      }

      return {
        success: true,
        value: { ...plan, lockedVersions: report.value, review: review.value },
      };
    },
    finish: async (update) =>
    {
      const { lockfile } = update.plan;
      const lostMacToolchain = formatLostMacToolchain(update.previous.lockfile, lockfile);

      if (lostMacToolchain !== null)
      {
        params.context.report({ kind: 'notice', text: lostMacToolchain });
      }

      params.context.report({ kind: 'activity', label: 'Linking packages', progress: null });

      const targetFolderPaths = buildTargetFolderPaths({
        lockfile: lockfile,
        projectFolderPath: params.projectFolderPath,
        getPackageFolderPath: params.context.store.getPackageFolderPath,
      });
      const linked = await saveCrateLinks({
        projectFolderPath: params.projectFolderPath,
        targetFolderPaths: targetFolderPaths,
      });

      return linked.success ? { success: true, value: { ...update, links: linked.value } } : linked;
    },
  });

  if (!updated.success)
  {
    return updated;
  }

  const { previous, plan, lockfileChanged, links } = updated.value;
  const installedDownloads = listLockedRegistryVersions(plan.lockfile).filter((locked) =>
  {
    return downloadedVersions.some((downloaded) => isDeepStrictEqual(downloaded, locked));
  });
  const report = buildInstallReport({ context: params.context, plan: plan, lockedVersions: plan.lockedVersions });

  return {
    success: true,
    value: {
      previous: previous,
      plan: plan,
      result: {
        packages: plan.lockfile.packages,
        lockfileChanged: lockfileChanged,
        downloaded: installedDownloads.map((locked) => locked.name),
        links: links,
        ...report,
      },
      report: report,
      review: plan.review,
    },
  };
};

export const installProject = (params: InstallParams): Promise<BellResult<ProjectInstall>> =>
{
  return installReviewedProject({
    ...params,
    reviewChange: () => Promise.resolve({ success: true, value: null }),
  });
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
      loadFiles: (folderPath) =>
        loadProjectFilesForInstall(folderPath, {
          // Only the flag itself or a yes replaces a file from before bell 0.9.0.
          mayMove: lockfileOption === false || confirmedMove !== null,
          mayMerge: !isFrozen,
        }),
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

        return isFrozen
          ? planFrozenInstall(inputs)
          : resolveInstall({ released: new Set(), young: { kind: 'wait' } });
      },
    });

    if (!installed.success)
    {
      return installed;
    }

    const { previous, plan, result } = installed.value;

    if (previous.conflictText !== undefined)
    {
      context.report({
        kind: 'notice',
        text: 'Resolved the merge conflict in rattlebell.lock. Review it before committing.',
      });
    }

    return { success: true, value: { ...result, move: buildInstallMove(previous.move, plan.manifest.rattle) } };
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
