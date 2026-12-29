import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProofPackage } from '@rattlebell/proof-system/proof-project';
import type { CrateAnswer } from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { EarlierLockfileOrigin } from '../lib/earlier-lockfile.ts';
import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type {
  BisectedVersion,
  BisectOutcome,
  BisectResult,
  BisectStateRecord,
  Culprit,
  CulpritComparison,
  CulpritPackage,
  FoundCulprit,
  FoundPackage,
  RecordedState,
} from '../resolve/bisect/bisect-result.ts';
import type { BisectInputs, BisectPlan, StateGraphSearch } from '../resolve/bisect/changes.ts';
import type { Restore } from '../resolve/bisect/restore.ts';
import type { BisectEnd, BisectEndFound, BisectState } from '../resolve/bisect/search.ts';
import type { LoadedContracts } from '../resolve/loaded-contracts.ts';
import type { LoadToolchains } from '../resolve/toolchain-lock.ts';
import type { OpenedLockedProofRun } from './project-run.ts';

import { join, resolve } from 'node:path';

import { runNotingInterrupt } from '@rattlebell/child-process/interrupt';
import { collectEachResult } from '@rattlebell/contract/errors';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import { createFolder } from '../lib/file-system.ts';
import { formatNumber } from '../lib/format-number.ts';
import { listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { findNotStoredError, nameEachMissingDocument } from '../lib/offline.ts';
import { downloadMissingTarballs, findMissingTarballTexts } from '../lib/package-downloads.ts';
import { copySourceFiles } from '../lib/source-files.ts';
import { runInNewWorkFolder, runInStoreWorkFolder } from '../lib/work-folder.ts';
import {
  bisectEndToOutcome,
  buildProvedRecord,
  listChangeNames,
  listFoundCulprits,
  recordToAnswer,
} from '../resolve/bisect/bisect-result.ts';
import { listStateVersions, loadStateGraph, planBisect } from '../resolve/bisect/changes.ts';
import { loadRestore } from '../resolve/bisect/restore.ts';
import {
  buildBaseState,
  buildCurrentState,
  countProofsAtMost,
  findNextMove,
  isSameState,
} from '../resolve/bisect/search.ts';
import { buildNamedVersionFixes } from '../resolve/version-fixes.ts';
import { DIFF_COMMAND_TEXT, loadContractsComparison, loadVersionContracts } from './contracts-documents.ts';
import { openLockedProofRun } from './project-run.ts';
import { loadStoredProject } from './stored-project.ts';

export const BISECT_COMMAND_TEXT = 'bell bisect';

// How many packages an activity names before it counts the rest.
const NAMED_PACKAGE_MAX_COUNT = 3;

const INTERRUPTED_REASON = 'The run was interrupted before this was known.';

type BisectParams = {
  context: CommandContext;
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

type BisectRun = {
  params: BisectParams;
  // Those of params, whose documents load no more after an interrupt.
  inputs: BisectInputs;
  plan: BisectPlan;
  proofMaxCount: number;
  opened: OpenedLockedProofRun;
  // The copies of the project, which stands first, and of each path dependency.
  ownPackages: [ProofPackage, ...ProofPackage[]];
  workFolderPath: string;
  isInterrupted: () => boolean;
};

// What the search adds to with each state.
type SearchProgress = {
  recorded: RecordedState[];
  // The record of each graph a proof answered.
  provedRecords: Map<string, BisectStateRecord>;
  startedProofCount: number;
};

type FinishedSearch = {
  recorded: RecordedState[];
  // null for a search an interrupt ended.
  end: BisectEnd | null;
};

// A state with a graph.
type StateGraph = {
  state: BisectState;
  lockfile: LockfileFormat2;
  versions: BisectedVersion[];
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

const copyOwnPackage = async (ownPackage: ProofPackage, toFolderPath: string): Promise<BellResult<ProofPackage>> =>
{
  // A package without a source gets its folder too, which the search for its programs reads.
  const created = await createFolder({ folderPath: toFolderPath });

  if (!created.success)
  {
    return created;
  }

  const copied = await copySourceFiles({ fromFolderPath: ownPackage.folderPath, toFolderPath: toFolderPath });

  return copied.success
    ? { success: true, value: { manifest: ownPackage.manifest, folderPath: toFolderPath } }
    : copied;
};

const copyOwnPackages = async (
  params: BisectParams,
  workFolderPath: string,
): Promise<BellResult<BisectRun['ownPackages']>> =>
{
  // The name of a package is a folder name, and a project holds each name once.
  const getCopyFolderPath = (ownPackage: ProofPackage): string =>
  {
    return join(workFolderPath, 'sources', ownPackage.manifest.name);
  };
  const root: ProofPackage = { manifest: params.inputs.root, folderPath: params.projectFolderPath };
  const locals = Object.values(params.inputs.locals).map((local): ProofPackage =>
  {
    return { manifest: local.manifest, folderPath: resolve(params.projectFolderPath, local.path) };
  });
  const copiedRoot = await copyOwnPackage(root, getCopyFolderPath(root));

  if (!copiedRoot.success)
  {
    return copiedRoot;
  }

  const copiedLocals = await collectEachResult(locals, (local) => copyOwnPackage(local, getCopyFolderPath(local)));

  return copiedLocals.success
    ? { success: true, value: [copiedRoot.value, ...copiedLocals.value] }
    : copiedLocals;
};

// The packages that stand past their start, in the order of the plan.
const formatMovedPackages = (plan: BisectPlan, versions: BisectedVersion[]): string =>
{
  if (plan.changes.length === 0)
  {
    return 'the project as it stands';
  }

  const startVersions = new Map(
    plan.changes.flatMap((change) => change.packages).map(({ name, leftVersion }) => [name, leftVersion]),
  );
  const movedTexts = versions
    .filter(({ name, version }) => startVersions.get(name) !== version)
    .map(({ name, version }) => formatPackageVersionDisplayName(name, version));

  if (movedTexts.length === 0)
  {
    return 'every package at its start';
  }

  const namedTexts = movedTexts.slice(0, NAMED_PACKAGE_MAX_COUNT);
  const unnamedCount = movedTexts.length - namedTexts.length;

  return unnamedCount === 0
    ? namedTexts.join(', ')
    : `${namedTexts.join(', ')}, and ${formatNumber(unnamedCount)} more`;
};

const formatMoreProofsNotice = (recorded: RecordedState[]): string =>
{
  // With a verdict for every state, one package at fault stays within the bound.
  return recorded.some(({ record }) => recordToAnswer(record) === 'none')
    ? 'More proofs than announced: some states gave no answer, and the packages at fault may fail only together.'
    : 'More proofs than announced: the packages at fault fail only together.';
};

const reportProofStart = (run: BisectRun, progress: SearchProgress, versions: BisectedVersion[]): void =>
{
  const proofNumber = progress.startedProofCount;

  if (proofNumber === run.proofMaxCount + 1)
  {
    run.params.context.report({ kind: 'notice', text: formatMoreProofsNotice(progress.recorded) });
  }

  const boundText = proofNumber > run.proofMaxCount ? '' : ` of at most ${formatNumber(run.proofMaxCount)}`;

  run.params.context.report({
    kind: 'activity',
    label: `Proof ${formatNumber(proofNumber)}${boundText}: ${formatMovedPackages(run.plan, versions)}`,
    progress: null,
  });
};

// Offline, the error names each version the package store lacks, where a download would say only that it sent nothing.
const findStateNotStoredError = async (
  context: CommandContext,
  versions: LockedRegistryVersion[],
): Promise<BellError | null> =>
{
  return context.offline === null
    ? null
    : findNotStoredError(await findMissingTarballTexts(context.store, versions));
};

const formatMismatchFix = (plan: BisectPlan, state: BisectState): string =>
{
  return isSameState(state, buildCurrentState(plan.changes))
    ? `Take another version of the package into the project, then run \`${BISECT_COMMAND_TEXT}\` again.`
    : 'Name another commit, or the path of another lockfile, with `--good`.';
};

const proveState = async (params: {
  run: BisectRun;
  progress: SearchProgress;
  graph: StateGraph;
}): Promise<BellResult<CrateAnswer[]>> =>
{
  const { run, graph } = params;
  const [root] = run.ownPackages;
  const lockedVersions = listLockedRegistryVersions(graph.lockfile);
  const notStoredError = await findStateNotStoredError(run.params.context, lockedVersions);

  if (notStoredError !== null)
  {
    return { success: false, error: notStoredError };
  }

  const project = await loadStoredProject({
    context: run.params.context,
    versions: lockedVersions,
    ownPackages: run.ownPackages,
    root: { name: root.manifest.name, folderPath: root.folderPath },
    commandText: BISECT_COMMAND_TEXT,
    sourceText: `A package below ${formatPackageDisplayName(root.manifest.name)}`,
    mismatchFix: formatMismatchFix(run.plan, graph.state),
  });

  if (!project.success)
  {
    return project;
  }

  params.progress.startedProofCount += 1;
  reportProofStart(run, params.progress, graph.versions);

  const outcome = await runInNewWorkFolder({
    parentFolderPath: run.workFolderPath,
    prefix: 'proof-',
    // It goes with the folder around it.
    reportLeftover: () => null,
    run: (workFolderPath) =>
    {
      return run.opened.proofSystem.proveProject({
        ...run.opened.run,
        project: project.value,
        workFolderPath: workFolderPath,
        timeoutSeconds: run.params.timeoutSeconds,
        isInterrupted: run.isInterrupted,
      });
    },
  });

  return outcome.success ? { success: true, value: outcome.value.crates } : outcome;
};

const formatMissingGraph = (search: Exclude<StateGraphSearch, { kind: 'found'; }>): string =>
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
  versions: BisectedVersion[];
  error: BellError;
}): BellResult<BisectStateRecord> =>
{
  const { changes } = params.run.plan;
  const isEnd = [buildBaseState(changes), buildCurrentState(changes)].some((end) => isSameState(end, params.state));

  return isEnd
    ? { success: false, error: params.error }
    : { success: true, value: { kind: 'not-proved', versions: params.versions, reason: params.error.message } };
};

// The same text for two states of the same packages; the own packages are the same in every state.
const formatGraphKey = (lockfile: LockfileFormat2): string =>
{
  return listLockedRegistryVersions(lockfile).map(({ name, version }) => `${name}@${version}`).toSorted().join(' ');
};

const loadStateRecord = async (
  run: BisectRun,
  progress: SearchProgress,
  state: BisectState,
): Promise<BellResult<BisectStateRecord>> =>
{
  const search = await loadStateGraph({ inputs: run.inputs, plan: run.plan, state: state });
  const lockfile = search.success && search.value.kind === 'found' ? search.value.lockfile : null;
  const versions = listStateVersions({ plan: run.plan, state: state, lockfile: lockfile });

  if (!search.success)
  {
    return settleFailedState({ run: run, state: state, versions: versions, error: search.error });
  }

  if (search.value.kind !== 'found')
  {
    return {
      success: true,
      value: { kind: 'not-proved', versions: versions, reason: formatMissingGraph(search.value) },
    };
  }

  const graphKey = formatGraphKey(search.value.lockfile);
  const provedRecord = progress.provedRecords.get(graphKey);

  if (provedRecord !== undefined)
  {
    return { success: true, value: provedRecord };
  }

  const crates = await proveState({
    run: run,
    progress: progress,
    graph: { state: state, lockfile: search.value.lockfile, versions: versions },
  });

  if (!crates.success)
  {
    return settleFailedState({ run: run, state: state, versions: versions, error: crates.error });
  }

  const record = buildProvedRecord(versions, crates.value);

  progress.provedRecords.set(graphKey, record);

  return { success: true, value: record };
};

const searchChanges = async (run: BisectRun): Promise<BellResult<FinishedSearch>> =>
{
  const progress: SearchProgress = { recorded: [], provedRecords: new Map(), startedProofCount: 0 };

  while (!run.isInterrupted())
  {
    const answered = progress.recorded.map(({ state, record }) => ({ state: state, answer: recordToAnswer(record) }));
    const move = findNextMove(run.plan.changes, answered);

    if (move.kind === 'end')
    {
      return { success: true, value: { recorded: progress.recorded, end: move.end } };
    }

    const record = await loadStateRecord(run, progress, move.state);

    // What an interrupt cut short is neither an answer nor an error.
    if (run.isInterrupted())
    {
      break;
    }

    if (!record.success)
    {
      return record;
    }

    progress.recorded.push({ state: move.state, record: record.value });
  }

  return { success: true, value: { recorded: progress.recorded, end: null } };
};

// A program an interrupt ended answers with an error of its own, which says nothing about its work.
const formatUnknownReason = (run: BisectRun, error: BellError): string =>
{
  return run.isInterrupted() ? INTERRUPTED_REASON : error.message;
};

const loadSettledRestore = async (
  run: BisectRun,
  culprits: [FoundCulprit, ...FoundCulprit[]],
): Promise<Restore> =>
{
  run.params.context.report({ kind: 'activity', label: 'Looking for the way back', progress: null });

  const restore = await loadRestore({ inputs: run.inputs, culprits: culprits, registry: run.params.registry });

  return restore.success ? restore.value : { kind: 'unsettled', reason: formatUnknownReason(run, restore.error) };
};

const compareFoundVersions = async (run: BisectRun, found: FoundPackage): Promise<CulpritComparison> =>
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

  const loadSide = (version: FoundPackage['lastGoodVersion']): Promise<BellResult<LoadedContracts>> =>
  {
    return loadVersionContracts({
      context: run.params.context,
      commandText: BISECT_COMMAND_TEXT,
      name: found.name,
      version: version,
      fixes: buildNamedVersionFixes(DIFF_COMMAND_TEXT, found.name),
      loadDocument: run.inputs.loadDocument,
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

const loadFoundOutcome = async (
  run: BisectRun,
  recorded: RecordedState[],
  end: BisectEndFound,
): Promise<BisectOutcome> =>
{
  const foundCulprits = listFoundCulprits({ plan: run.plan, found: end.found, recorded: recorded });
  const restore = await loadSettledRestore(run, foundCulprits);
  const culprits = await mapEachInTurn(foundCulprits, async (culprit): Promise<Culprit> =>
  {
    const packages = await mapEachInTurn(culprit.packages, async (found): Promise<CulpritPackage> =>
    {
      return { ...found, comparison: await compareFoundVersions(run, found) };
    });

    return { ...culprit, packages: packages };
  });

  return {
    kind: 'found',
    culprits: culprits,
    openPartners: listChangeNames(run.plan, end.openPartners),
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
    ? loadFoundOutcome(run, search.recorded, search.end)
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
      laterStarts: run.plan.laterStarts,
      // Two states of one graph share its record, which counts as one proof.
      states: [...new Set(search.value.recorded.map(({ record }) => record))],
      outcome: await loadOutcome(run, search.value),
    },
  };
};

const buildInterruptibleInputs = (inputs: BisectInputs, isInterrupted: () => boolean): BisectInputs =>
{
  return {
    ...inputs,
    loadDocument: async (name) =>
    {
      return isInterrupted()
        ? {
          success: false,
          error: {
            code: 'build-failed',
            message: INTERRUPTED_REASON,
            fix: `Run \`${BISECT_COMMAND_TEXT}\` again.`,
          },
        }
        : inputs.loadDocument(name);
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

  const proofMaxCount = countProofsAtMost(plan.changes);

  params.context.report({ kind: 'notice', text: formatProofBound(plan, proofMaxCount) });

  return runNotingInterrupt((isInterrupted) =>
  {
    return runInStoreWorkFolder({
      store: params.context.store,
      jobName: 'bisect',
      run: async (workFolderPath) =>
      {
        const ownPackages = await copyOwnPackages(params, workFolderPath);

        return ownPackages.success
          ? runBisect({
            params: params,
            inputs: buildInterruptibleInputs(params.inputs, isInterrupted),
            plan: plan,
            proofMaxCount: proofMaxCount,
            opened: opened.value,
            ownPackages: ownPackages.value,
            workFolderPath: workFolderPath,
            isInterrupted: isInterrupted,
          })
          : ownPackages;
      },
    });
  });
};
