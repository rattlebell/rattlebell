import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageAtVersion } from '@rattlebell/contract/names';
import type {
  CrateAnswer,
  InstalledProofToolchain,
  PackagePrograms,
  ProofCrate,
  ProofProject,
} from '@rattlebell/proof-system/proof-system';

import type { EarlierLockfileOrigin } from '../lib/earlier-lockfile.ts';
import type { InterruptibleContext } from '../lib/interruptible-context.ts';
import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { BisectPlan } from '../resolve/bisect/bisect-plan.ts';
import type { BisectOutcome, BisectResult, Culprit, CulpritPackage } from '../resolve/bisect/bisect-result.ts';
import type { BisectInputs, StateGraphSearch } from '../resolve/bisect/changes.ts';
import type {
  BisectStateRecord,
  FoundPackage,
  FoundSearch,
  RecordedState,
  RestoredChange,
} from '../resolve/bisect/found-culprits.ts';
import type { Restore } from '../resolve/bisect/restore.ts';
import type { BisectEnd, BisectEndFound, BisectState } from '../resolve/bisect/search.ts';
import type { PackageComparison } from '../resolve/contracts/versions-comparison.ts';
import type { LoadedContracts } from '../resolve/loaded-contracts.ts';
import type { ProjectGraphSearchUnsuccessful } from '../resolve/resolve.ts';
import type { LoadToolchains } from '../resolve/toolchain-lock.ts';
import type { ToolchainRun } from './project-run.ts';

import { join, resolve } from 'node:path';

import { runAbortingOnInterrupt } from '@rattlebell/child-process/interrupt';
import { collectEachResult } from '@rattlebell/contract/errors';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { dependencyRules, projectRules } from '@rattlebell/proof-system/package/rules';
import { formatLimitedList } from '@rattlebell/resolver/format-limited-list';

import { OTHER_EARLIER_LOCKFILE_FIX } from '../lib/earlier-lockfile.ts';
import { createFolder } from '../lib/file-system.ts';
import { formatNumber } from '../lib/format-number.ts';
import { loadCratePrograms, loadSourceCrate } from '../lib/installed-packages.ts';
import { listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { nameEachMissingDocument } from '../lib/offline.ts';
import { downloadMissingTarballs } from '../lib/package-downloads.ts';
import { copySourceFiles } from '../lib/source-files.ts';
import { runInNewWorkFolder, runInStoreWorkFolder } from '../lib/work-folder.ts';
import { getStepVersions } from '../resolve/bisect/bisect-plan.ts';
import { bisectEndToOutcome, listOpenPartnerNames } from '../resolve/bisect/bisect-result.ts';
import { listStateVersions, loadStateGraph, planBisect } from '../resolve/bisect/changes.ts';
import {
  buildProvedRecord,
  listFoundCulprits,
  listRestoredChanges,
  recordToAnswer,
} from '../resolve/bisect/found-culprits.ts';
import { loadRestore } from '../resolve/bisect/restore.ts';
import { buildBaseState, countProofsAtMost, findNextMove, findStateEndpoint } from '../resolve/bisect/search.ts';
import { DIFF_COMMAND_TEXT } from '../resolve/contracts/diff-command.ts';
import { buildNamedVersionFixes } from '../resolve/version-fixes.ts';
import { loadContractsComparison, loadVersionContracts } from './contracts-documents.ts';
import { openLockedProofRun } from './project-run.ts';
import { loadStoredProject } from './stored-project.ts';

export const BISECT_COMMAND_TEXT = 'bell bisect';

// How many packages an activity names before it counts the rest.
const NAMED_PACKAGE_MAX_COUNT = 3;

const INTERRUPTED_REASON = 'The run was interrupted before this was known.';

// Ends a resolution after an interrupt. Its callers drop it or state INTERRUPTED_REASON, so no person reads its code or
// its fix.
const interruptedError: BellError = {
  code: 'build-failed',
  message: INTERRUPTED_REASON,
  fix: `Run \`${BISECT_COMMAND_TEXT}\` again.`,
};

// The loaders of the inputs and loadToolchains are built from the same context, so an interrupt ends their requests too.
type BisectParams = InterruptibleContext & {
  projectFolderPath: string;
  inputs: BisectInputs;
  earlierOrigin: EarlierLockfileOrigin;
  // Those of the run of the command, so the list is read once.
  loadToolchains: LoadToolchains;
  // The value of --registry a command shown to a person needs, null for none.
  registry: string | null;
  // Of each proof; null for no bound.
  timeoutSeconds: number | null;
};

type PlannedBisect = {
  plan: BisectPlan;
  // Of the current state and of the one at the start of every change, each once.
  endVersions: LockedRegistryVersion[];
};

// Read from the folder of each package itself, since a copy holds nothing of an entry of crates/ or bins/ that is no
// crate, such as one a fault names.
type CopiedSources = {
  // The project and each path dependency, each in the folder of its copy.
  ownCrates: ProofCrate[];
  // Of the project.
  programs: PackagePrograms;
};

type BisectRun = CopiedSources & {
  // With the inputs whose documents load no more after an interrupt.
  params: BisectParams;
  plan: BisectPlan;
  proofMaxCount: number;
  opened: ToolchainRun<InstalledProofToolchain>;
  workFolderPath: string;
  isInterrupted: () => boolean;
};

// What the search adds to with each state.
type SearchProgress = {
  recorded: RecordedState[];
  // The record of each graph whose proof started, also of one that failed.
  graphRecords: Map<string, BisectStateRecord>;
  startedProofCount: number;
};

type FinishedSearch = {
  recorded: RecordedState[];
  // null for a search an interrupt ended.
  end: BisectEnd | null;
};

const planEnds = async (inputs: BisectInputs): Promise<BellResult<PlannedBisect>> =>
{
  const plan = await planBisect(inputs);

  if (!plan.success)
  {
    return plan;
  }

  const base = await loadStateGraph({
    inputs: inputs,
    plan: plan.value,
    state: buildBaseState(plan.value.changes),
  });

  if (!base.success)
  {
    return base;
  }

  const lockfiles = base.value.kind === 'found' ? [inputs.current, base.value.lockfile] : [inputs.current];
  const versionsByIntegrity = new Map(
    lockfiles.flatMap(listLockedRegistryVersions).map((version) => [version.integrity, version]),
  );

  return { success: true, value: { plan: plan.value, endVersions: [...versionsByIntegrity.values()] } };
};

const formatProofBound = (plan: BisectPlan, proofMaxCount: number): string =>
{
  return plan.changes.length === 0
    ? 'One proof, since no package has an earlier version to go back to.'
    : `At most ${
      formatNumber(proofMaxCount)
    } proofs where one package is at fault; packages that fail only together, and proofs without an answer, add more.`;
};

const copyOwnCrate = async (ownCrate: ProofCrate, toFolderPath: string): Promise<BellResult<ProofCrate>> =>
{
  // A package without a source gets its folder too, which its crate names.
  const created = await createFolder({ folderPath: toFolderPath });

  if (!created.success)
  {
    return created;
  }

  const copied = await copySourceFiles({ fromFolderPath: ownCrate.folderPath, toFolderPath: toFolderPath });

  return copied.success ? { success: true, value: { ...ownCrate, folderPath: toFolderPath } } : copied;
};

const copyOwnCrates = async (
  params: BisectParams,
  workFolderPath: string,
): Promise<BellResult<CopiedSources>> =>
{
  const locals = await collectEachResult(Object.values(params.inputs.locals), (local) =>
  {
    return loadSourceCrate({
      manifest: local.manifest,
      folderPath: resolve(params.projectFolderPath, local.path),
      rules: dependencyRules,
    });
  });

  if (!locals.success)
  {
    return locals;
  }

  const root = await loadSourceCrate({
    manifest: params.inputs.root,
    folderPath: params.projectFolderPath,
    rules: projectRules,
  });

  if (!root.success)
  {
    return root;
  }

  const programs = await loadCratePrograms(root.value, projectRules);

  if (!programs.success)
  {
    return programs;
  }

  const ownCrates = await collectEachResult([root.value, ...locals.value], (ownCrate) =>
  {
    // The name of a package is a folder name, and a project holds each name once.
    return copyOwnCrate(ownCrate, join(workFolderPath, 'sources', ownCrate.name));
  });

  return ownCrates.success
    ? { success: true, value: { ownCrates: ownCrates.value, programs: programs.value } }
    : ownCrates;
};

// The packages that stand past their start, in the order of the plan.
const formatMovedPackages = (plan: BisectPlan, versions: PackageAtVersion[]): string =>
{
  if (plan.changes.length === 0)
  {
    return 'the project as it stands';
  }

  const startVersions = new Map(plan.changes.flatMap((change) => [...getStepVersions(change, 0)]));
  const movedTexts = versions
    .filter(({ name, version }) => startVersions.get(name) !== version)
    .map(({ name, version }) => formatPackageVersionDisplayName(name, version));

  return movedTexts.length === 0
    ? 'every package at its start'
    : formatLimitedList({ texts: movedTexts, limit: NAMED_PACKAGE_MAX_COUNT, separator: ', ' });
};

const formatMoreProofsNotice = (recorded: RecordedState[]): string =>
{
  // With a verdict for every state, one package at fault stays within the bound.
  return recorded.some(({ record }) => recordToAnswer(record) === 'none')
    ? 'More proofs than announced: some states gave no answer, and the packages at fault may fail only together.'
    : 'More proofs than announced: the packages at fault fail only together.';
};

const reportProofStart = (params: {
  run: BisectRun;
  progress: SearchProgress;
  versions: PackageAtVersion[];
}): void =>
{
  const proofNumber = params.progress.startedProofCount;

  if (proofNumber === params.run.proofMaxCount + 1)
  {
    params.run.params.context.report({ kind: 'notice', text: formatMoreProofsNotice(params.progress.recorded) });
  }

  const boundText = proofNumber > params.run.proofMaxCount
    ? ''
    : ` of at most ${formatNumber(params.run.proofMaxCount)}`;

  params.run.params.context.report({
    kind: 'activity',
    label: `Proof ${formatNumber(proofNumber)}${boundText}: ${formatMovedPackages(params.run.plan, params.versions)}`,
    progress: null,
  });
};

const formatMismatchFix = (plan: BisectPlan, state: BisectState): string =>
{
  switch (findStateEndpoint(plan.changes, state))
  {
    case 'current':
      return `Take another version of the package into the project, then run \`${BISECT_COMMAND_TEXT}\` again.`;
    case 'base':
      return OTHER_EARLIER_LOCKFILE_FIX;
    case null:
      return `Nothing to do: \`${BISECT_COMMAND_TEXT}\` steps over a version between the two lockfiles that it cannot prove.`;
  }
};

const loadStateProject = async (params: {
  run: BisectRun;
  state: BisectState;
  lockfile: LockfileFormat2;
}): Promise<BellResult<ProofProject>> =>
{
  return loadStoredProject({
    context: params.run.params.context,
    versions: listLockedRegistryVersions(params.lockfile),
    ownCrates: params.run.ownCrates,
    rootName: params.run.params.inputs.root.name,
    loadPrograms: () => Promise.resolve({ success: true, value: params.run.programs }),
    commandText: BISECT_COMMAND_TEXT,
    sourceText: `A package below ${formatPackageDisplayName(params.run.params.inputs.root.name)}`,
    mismatchFix: formatMismatchFix(params.run.plan, params.state),
  });
};

const proveState = async (params: {
  run: BisectRun;
  progress: SearchProgress;
  versions: PackageAtVersion[];
  project: ProofProject;
}): Promise<BellResult<CrateAnswer[]>> =>
{
  params.progress.startedProofCount += 1;
  reportProofStart({ run: params.run, progress: params.progress, versions: params.versions });

  const outcome = await runInNewWorkFolder({
    parentFolderPath: params.run.workFolderPath,
    prefix: 'proof-',
    run: (workFolderPath) =>
    {
      return params.run.opened.proofSystem.proveProject({
        ...params.run.opened.run,
        project: params.project,
        workFolderPath: workFolderPath,
        timeoutSeconds: params.run.params.timeoutSeconds,
        isInterrupted: params.run.isInterrupted,
      });
    },
  });

  return outcome.success ? { success: true, value: outcome.value.crates } : outcome;
};

const formatMissingGraph = (search: ProjectGraphSearchUnsuccessful): string =>
{
  switch (search.kind)
  {
    case 'no-graph':
      return 'No versions of the other packages fit together with these.';
    case 'gave-up':
      return 'The search for versions of the other packages that fit together with these gave up, so nobody knows whether there are any.';
  }
};

// An hour of proofs must not end in one lost request, so only at one of the two ends is it the error of the command.
const settleFailedState = (params: {
  run: BisectRun;
  state: BisectState;
  versions: PackageAtVersion[];
  error: BellError;
}): BellResult<BisectStateRecord> =>
{
  return findStateEndpoint(params.run.plan.changes, params.state) === null
    ? { success: true, value: { kind: 'not-proved', versions: params.versions, reason: params.error.message } }
    : { success: false, error: params.error };
};

// The same text for two states of the same packages; the own packages are the same in every state.
const formatGraphKey = (lockfile: LockfileFormat2): string =>
{
  return listLockedRegistryVersions(lockfile).map(({ name, version }) => `${name}@${version}`).toSorted().join(' ');
};

const loadStateRecord = async (params: {
  run: BisectRun;
  progress: SearchProgress;
  state: BisectState;
  search: BellResult<StateGraphSearch>;
  versions: PackageAtVersion[];
}): Promise<BellResult<BisectStateRecord>> =>
{
  const settleError = (error: BellError): BellResult<BisectStateRecord> =>
  {
    return settleFailedState({ run: params.run, state: params.state, versions: params.versions, error: error });
  };

  if (!params.search.success)
  {
    return settleError(params.search.error);
  }

  if (params.search.value.kind !== 'found')
  {
    return {
      success: true,
      value: { kind: 'not-proved', versions: params.versions, reason: formatMissingGraph(params.search.value) },
    };
  }

  const graphKey = formatGraphKey(params.search.value.lockfile);
  const knownRecord = params.progress.graphRecords.get(graphKey);

  if (knownRecord !== undefined)
  {
    return { success: true, value: knownRecord };
  }

  const project = await loadStateProject({
    run: params.run,
    state: params.state,
    lockfile: params.search.value.lockfile,
  });

  // No proof started, so a later state of this graph may try the download again.
  if (!project.success)
  {
    return settleError(project.error);
  }

  const crates = await proveState({
    run: params.run,
    progress: params.progress,
    versions: params.versions,
    project: project.value,
  });
  const record: BellResult<BisectStateRecord> = crates.success
    ? { success: true, value: buildProvedRecord(params.versions, crates.value) }
    : settleError(crates.error);

  if (record.success)
  {
    params.progress.graphRecords.set(graphKey, record.value);
  }

  return record;
};

const loadRecordedState = async (params: {
  run: BisectRun;
  progress: SearchProgress;
  state: BisectState;
}): Promise<BellResult<RecordedState>> =>
{
  const search = await loadStateGraph({
    inputs: params.run.params.inputs,
    plan: params.run.plan,
    state: params.state,
  });
  const lockfile = search.success && search.value.kind === 'found' ? search.value.lockfile : null;
  const record = await loadStateRecord({
    run: params.run,
    progress: params.progress,
    state: params.state,
    search: search,
    versions: listStateVersions({ plan: params.run.plan, state: params.state, lockfile: lockfile }),
  });

  if (!record.success)
  {
    return record;
  }

  return {
    success: true,
    value: {
      state: params.state,
      record: record.value,
      graphVersions: lockfile === null ? [] : listLockedRegistryVersions(lockfile),
    },
  };
};

const searchChanges = async (run: BisectRun): Promise<BellResult<FinishedSearch>> =>
{
  const progress: SearchProgress = { recorded: [], graphRecords: new Map(), startedProofCount: 0 };

  while (!run.isInterrupted())
  {
    const answered = progress.recorded.map(({ state, record }) => ({ state: state, answer: recordToAnswer(record) }));
    const move = findNextMove(run.plan.changes, answered);

    if (move.kind !== 'prove')
    {
      return { success: true, value: { recorded: progress.recorded, end: move } };
    }

    const recordedState = await loadRecordedState({ run: run, progress: progress, state: move.state });

    // What an interrupt cut short is neither an answer nor an error.
    if (run.isInterrupted())
    {
      break;
    }

    if (!recordedState.success)
    {
      return recordedState;
    }

    progress.recorded.push(recordedState.value);
  }

  return { success: true, value: { recorded: progress.recorded, end: null } };
};

// A program or a request an interrupt ended answers with an error of its own, which says nothing about its work.
const formatUnknownReason = (run: BisectRun, error: BellError): string =>
{
  return run.isInterrupted() ? INTERRUPTED_REASON : error.message;
};

const loadSettledRestore = async (run: BisectRun, changes: RestoredChange[]): Promise<Restore> =>
{
  run.params.context.report({ kind: 'activity', label: 'Looking for the way back', progress: null });

  const restore = await loadRestore({
    inputs: run.params.inputs,
    changes: changes,
    registry: run.params.registry,
  });

  return restore.success ? restore.value : { kind: 'unsettled', reason: formatUnknownReason(run, restore.error) };
};

const compareFoundVersions = async (run: BisectRun, found: FoundPackage): Promise<PackageComparison> =>
{
  if (run.isInterrupted())
  {
    return { kind: 'not-compared', reason: INTERRUPTED_REASON };
  }

  run.params.context.report({
    kind: 'activity',
    label: `Comparing the contracts of ${
      formatPackageVersionDisplayName(found.name, found.lastGoodVersion)
    } and ${found.firstBadVersion}`,
    progress: null,
  });

  const loadSide = async (version: FoundPackage['lastGoodVersion']): Promise<BellResult<LoadedContracts>> =>
  {
    return loadVersionContracts({
      context: run.params.context,
      commandText: BISECT_COMMAND_TEXT,
      name: found.name,
      version: version,
      fixes: buildNamedVersionFixes(DIFF_COMMAND_TEXT, found.name),
      loadDocument: run.params.inputs.loadDocument,
      loadToolchains: run.params.loadToolchains,
      isInterrupted: run.isInterrupted,
    });
  };
  const comparison = await loadContractsComparison({
    loadBefore: () => loadSide(found.lastGoodVersion),
    loadAfter: () => loadSide(found.firstBadVersion),
  });

  return comparison.success
    ? { kind: 'compared', ...comparison.value }
    : { kind: 'not-compared', reason: formatUnknownReason(run, comparison.error) };
};

const mapEachInTurn = async <TItem, TMapped>(
  [first, ...further]: [TItem, ...TItem[]],
  mapItem: (item: TItem) => Promise<TMapped>,
): Promise<[TMapped, ...TMapped[]]> =>
{
  const mapped: [TMapped, ...TMapped[]] = [await mapItem(first)];

  for (const item of further)
  {
    mapped.push(await mapItem(item));
  }

  return mapped;
};

const loadFoundOutcome = async (params: {
  run: BisectRun;
  recorded: RecordedState[];
  end: BisectEndFound;
}): Promise<BisectOutcome> =>
{
  const search: FoundSearch = { plan: params.run.plan, found: params.end.found, recorded: params.recorded };
  const foundCulprits = listFoundCulprits(search);
  const restore = await loadSettledRestore(params.run, listRestoredChanges(search));
  const culprits = await mapEachInTurn(foundCulprits, async (culprit): Promise<Culprit> =>
  {
    const packages = await mapEachInTurn(culprit.packages, async (found): Promise<CulpritPackage> =>
    {
      return { ...found, comparison: await compareFoundVersions(params.run, found) };
    });

    return { ...culprit, packages: packages };
  });

  return {
    kind: 'found',
    culprits: culprits,
    openPartners: listOpenPartnerNames({ plan: params.run.plan, end: params.end, culprits: foundCulprits }),
    restore: restore,
  };
};

const loadOutcome = async (run: BisectRun, search: FinishedSearch): Promise<BisectOutcome> =>
{
  if (search.end === null)
  {
    return { kind: 'interrupted' };
  }

  return search.end.kind === 'found'
    ? loadFoundOutcome({ run: run, recorded: search.recorded, end: search.end })
    : bisectEndToOutcome(run.plan, search.end);
};

const runBisect = async (run: BisectRun): Promise<BellResult<BisectResult>> =>
{
  const search = await searchChanges(run);

  if (!search.success)
  {
    return search;
  }

  return {
    success: true,
    value: {
      compiler: run.opened.run.toolchain.compiler,
      earlier: run.params.earlierOrigin,
      replacedStarts: run.plan.replacedStarts,
      // Two states of one graph share its record, which counts as one proof.
      states: [...new Set(search.value.recorded.map(({ record }) => record))],
      outcome: await loadOutcome(run, search.value),
    },
  };
};

// The aborted requests alone would not end a resolution whose documents were all loaded before.
const buildInterruptibleInputs = (inputs: BisectInputs, isInterrupted: () => boolean): BisectInputs =>
{
  return {
    ...inputs,
    loadDocument: async (name) =>
    {
      return isInterrupted() ? { success: false, error: interruptedError } : inputs.loadDocument(name);
    },
  };
};

// Moves the packages of a copy of the project between their earlier and their current versions, proves state after
// state, and answers which move broke the proof. It writes no file of the project. An interrupt ends it with what was
// found by then, once the first proof is ahead; before that, it ends the process.
export const bisectProject = async (params: BisectParams): Promise<BellResult<BisectResult>> =>
{
  params.context.report({ kind: 'activity', label: 'Comparing the two lockfiles', progress: null });

  const planned = await nameEachMissingDocument(params.inputs.loadDocument, (loadDocument) =>
  {
    return planEnds({ ...params.inputs, loadDocument: loadDocument });
  });

  if (!planned.success)
  {
    return planned;
  }

  const { plan, endVersions } = planned.value;
  const opened = await openLockedProofRun({
    context: params.context,
    commandText: BISECT_COMMAND_TEXT,
    files: {
      project: { folderPath: params.projectFolderPath, manifest: params.inputs.root },
      lockfile: params.inputs.current,
    },
    versions: endVersions,
  });

  if (!opened.success)
  {
    return opened;
  }

  const downloaded = await downloadMissingTarballs({ context: params.context, versions: endVersions });

  if (!downloaded.success)
  {
    return downloaded;
  }

  const isInterrupted = (): boolean => params.interrupt.signal.aborted;

  return runAbortingOnInterrupt(params.interrupt, () =>
  {
    return runInStoreWorkFolder({
      store: params.context.store,
      jobName: 'bisect',
      run: async (workFolderPath) =>
      {
        const copied = await copyOwnCrates(params, workFolderPath);

        if (!copied.success)
        {
          return copied;
        }

        const proofMaxCount = countProofsAtMost(plan.changes);

        // Tells a person that the project may change from here on, so it waits for the copy.
        params.context.report({ kind: 'notice', text: formatProofBound(plan, proofMaxCount) });

        return runBisect({
          ...copied.value,
          params: { ...params, inputs: buildInterruptibleInputs(params.inputs, isInterrupted) },
          plan: plan,
          proofMaxCount: proofMaxCount,
          opened: opened.value,
          workFolderPath: workFolderPath,
          isInterrupted: isInterrupted,
        });
      },
    });
  });
};
