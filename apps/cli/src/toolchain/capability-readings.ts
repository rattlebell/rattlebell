import type { CapabilityReading } from '@rattlebell/contract/capabilities';
import type { BellError, BellResult, Result } from '@rattlebell/contract/errors';
import type { LockedPackage, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { Integrity } from '@rattlebell/contract/versions';
import type { ProofCrateSource } from '@rattlebell/proof-system/proof-crate';
import type {
  CrateFunction,
  InstalledToolchain,
  ProofCrate,
  ProofProject,
} from '@rattlebell/proof-system/proof-system';

import { resolve } from 'node:path';

import { runNotingInterrupt } from '@rattlebell/child-process/interrupt';
import { buildCapabilityReading } from '@rattlebell/contract/capabilities';
import { findOwnEntry, formatPackageDisplayName, listPackageEntries } from '@rattlebell/contract/names';
import { noPackagePrograms } from '@rattlebell/proof-system/package/programs';
import { dependencyRules } from '@rattlebell/proof-system/package/rules';
import { buildProofProject, getRootCrate, toDependencyCrate } from '@rattlebell/proof-system/proof-project';

import type { CommandContext } from '../command.ts';
import type { InstalledProjectFiles } from '../lib/project-files.ts';
import type { PackageStore } from '../lib/store.ts';
import type { LockedSources } from '../resolve/capabilities/locked-sources.ts';
import type { PackageReadings, PackageReads } from '../resolve/capabilities/package-reads.ts';
import type { LocalPackage } from '../resolve/resolve.ts';
import type { ReviewingCommandText } from './host.ts';
import type { SourcesTexts } from './project-build.ts';
import type { OpenedBuildRun, ToolchainRun } from './project-run.ts';

import { formatCount } from '../lib/format-count.ts';
import { loadSourceCrate } from '../lib/installed-packages.ts';
import { findRegistryVersion } from '../lib/locked-packages.ts';
import { loadStoredPackage } from '../lib/stored-package.ts';
import { startTimeBound, toWholeSeconds } from '../lib/time-bound.ts';
import { runInStoreWorkFolder } from '../lib/work-folder.ts';
import {
  findNextRoot,
  listOpenNames,
  settleEveryOpen,
  settleFaulty,
  settleRead,
  startPackageReads,
} from '../resolve/capabilities/package-reads.ts';
import { buildCycleError, buildDependencyProofProject, formatProjectFault } from '../resolve/proof-project.ts';
import { buildDependencySourcesTexts, buildRejectedSourcesError, deriveSourcesTexts } from './project-build.ts';
import { CAPABILITIES_COMMAND_TEXT, openStoredToolchain } from './project-run.ts';

const reportReading = (context: CommandContext): void =>
{
  context.report({ kind: 'activity', label: 'Reading what the packages may do', progress: null });
};

// Fails for an interrupt alone, which counts whenever it comes, also where no child is there to receive it.
const loadUnlessInterrupted = <T>(
  interruptError: BellError,
  loadReadings: (isInterrupted: () => boolean) => Promise<T>,
): Promise<BellResult<T>> =>
{
  return runNotingInterrupt(async (isInterrupted): Promise<BellResult<T>> =>
  {
    const readings = await loadReadings(isInterrupted);

    return isInterrupted() ? { success: false, error: interruptError } : { success: true, value: readings };
  });
};

type ReadingBound = {
  getLeftSeconds: () => number;
  // Of each package still open once the time is over.
  overError: BellError;
  // In place of the fix of a run that failed.
  faultFix: string;
};

// What each run of the compiler shares, whichever graph its packages are of.
type ReadingRuns = {
  store: PackageStore;
  toolchainRun: ToolchainRun<InstalledToolchain>;
  // One folder for all of them: the proof system writes the project of each run anew.
  workFolderPath: string;
  isInterrupted: () => boolean;
  bound: ReadingBound | null;
};

// The packages of one graph, a part of which may be settled already.
type ReadingGraph = {
  reads: PackageReads;
  sources: Map<PackageName, LockedSources>;
  // The project itself, where it is one of the packages; null for a graph of locked packages alone.
  projectName: PackageName | null;
  getProject: (rootName: PackageName) => ProofProject;
  // Where the compiler rejects the project of this root.
  getSourcesTexts: (rootCrate: ProofCrate) => SourcesTexts;
};

type GraphReading = {
  // With each package settled, but where an interrupt ended the runs.
  reads: PackageReads;
  // Of each package no run answered, by the time, the machine, or the toolchain; null where the runs reached each one.
  endError: BellError | null;
  // Of the sources of each run that answered, by the root of the run.
  proofInputDigests: Map<PackageName, Integrity>;
};

// By each package of the run, also one without a function.
const groupReadings = (
  project: ProofProject,
  functions: CrateFunction[],
): Map<PackageName, CapabilityReading> =>
{
  return new Map(project.crates.map((crate) =>
  {
    return [crate.name, buildCapabilityReading(functions.filter((entry) => entry.crateName === crate.name))];
  }));
};

const saveReadings = async (params: {
  store: PackageStore;
  sources: ReadingGraph['sources'];
  readings: Map<PackageName, CapabilityReading>;
}): Promise<void> =>
{
  for (const [name, reading] of params.readings)
  {
    const key = params.sources.get(name)?.key ?? null;

    if (key !== null)
    {
      // One that could not be kept is read again the next time.
      await params.store.saveCapabilityReading(key, reading);
    }
  }
};

// Reads one root after the other until each package is settled, until no further run would answer, or until an interrupt.
const readOpenPackages = async (runs: ReadingRuns, graph: ReadingGraph): Promise<GraphReading> =>
{
  const proofInputDigests: GraphReading['proofInputDigests'] = new Map();
  let reads = graph.reads;

  const endRuns = (endError: BellError): GraphReading =>
  {
    return { reads: settleEveryOpen(reads, endError), endError: endError, proofInputDigests: proofInputDigests };
  };

  for (
    let rootName = findNextRoot(reads);
    rootName !== null && !runs.isInterrupted();
    rootName = findNextRoot(reads)
  )
  {
    const leftSeconds = runs.bound === null ? null : runs.bound.getLeftSeconds();

    if (runs.bound !== null && leftSeconds !== null && leftSeconds <= 0)
    {
      return endRuns(runs.bound.overError);
    }

    const project = graph.getProject(rootName);
    const outcome = await runs.toolchainRun.proofSystem.loadCrateFunctions({
      ...runs.toolchainRun.run,
      // The project itself as it is, so the digest of its sources is the one of a proof. Any other root as the packages
      // above it get it, so its reading is the same whichever package a run starts from.
      project: rootName === graph.projectName
        ? project
        : { ...project, crates: project.crates.map(toDependencyCrate) },
      workFolderPath: runs.workFolderPath,
      timeoutSeconds: leftSeconds === null ? null : toWholeSeconds(leftSeconds),
      isInterrupted: runs.isInterrupted,
    });

    if (!outcome.success)
    {
      return endRuns(runs.bound === null ? outcome.error : { ...outcome.error, fix: runs.bound.faultFix });
    }

    switch (outcome.value.kind)
    {
      case 'loaded':
      {
        const readings = groupReadings(project, outcome.value.functions);

        await saveReadings({ store: runs.store, sources: graph.sources, readings: readings });
        proofInputDigests.set(rootName, outcome.value.proofInputDigest);
        reads = settleRead(reads, readings);
        break;
      }
      case 'sources-rejected':
      {
        const error = buildRejectedSourcesError({
          ...graph.getSourcesTexts(getRootCrate(project)),
          project: project,
          errors: outcome.value.errors,
        });
        const rejectedNames = outcome.value.errors.map((sourceError) => sourceError.crateName);

        reads = settleFaulty(reads, [rootName, ...rejectedNames], error);
        break;
      }
      case 'timed-out':
      {
        if (runs.bound === null)
        {
          throw new Error('A run without a timeout was stopped by one.');
        }

        return endRuns(runs.bound.overError);
      }
    }
  }

  return { reads: reads, endError: null, proofInputDigests: proofInputDigests };
};

// In a throwaway folder, since what a kept one holds could change an answer.
const runReadings = <T>(
  store: PackageStore,
  read: (workFolderPath: string) => Promise<T>,
): Promise<BellResult<T>> =>
{
  return runInStoreWorkFolder({
    store: store,
    jobName: 'capability-run',
    run: async (workFolderPath) =>
    {
      return { success: true, value: await read(workFolderPath) };
    },
  });
};

export type ProjectCapabilityReadings = {
  readings: PackageReadings;
  // Of the project itself, by which a known proof is found; null where the run of the project gave no answer.
  proofInputDigest: Integrity | null;
};

const buildProjectGraph = (project: ProofProject, sources: ReadingGraph['sources']): ReadingGraph =>
{
  const projectName = getRootCrate(project).name;

  return {
    reads: startPackageReads({
      names: project.crates.map((crate) => crate.name),
      dependencyNames: new Map(project.crates.map((crate) => [crate.name, crate.dependencyNames])),
    }),
    sources: sources,
    projectName: projectName,
    getProject: (rootName) =>
    {
      return rootName === projectName
        ? project
        : buildDependencyProofProject(project, { name: rootName, programs: noPackagePrograms });
    },
    getSourcesTexts: (rootCrate) =>
    {
      return deriveSourcesTexts({
        rootCrate: rootCrate,
        projectName: projectName,
        commandText: CAPABILITIES_COMMAND_TEXT,
      });
    },
  };
};

type ProjectReadingParams = {
  context: CommandContext;
  opened: OpenedBuildRun;
  // Of the lockfile of the project.
  sources: Map<PackageName, LockedSources>;
};

const readProjectPackages = async (
  params: ProjectReadingParams,
  isInterrupted: () => boolean,
): Promise<ProjectCapabilityReadings> =>
{
  const graph = buildProjectGraph(params.opened.run.project, params.sources);

  reportReading(params.context);

  const reading = await runReadings(params.context.store, (workFolderPath) =>
  {
    const runs: ReadingRuns = {
      store: params.context.store,
      toolchainRun: params.opened,
      workFolderPath: workFolderPath,
      isInterrupted: isInterrupted,
      bound: null,
    };

    return readOpenPackages(runs, graph);
  });

  if (!reading.success)
  {
    return { readings: settleEveryOpen(graph.reads, reading.error).settled, proofInputDigest: null };
  }

  return {
    readings: reading.value.reads.settled,
    proofInputDigest: reading.value.proofInputDigests.get(getRootCrate(params.opened.run.project).name) ?? null,
  };
};

// Every package of an installed project and the project itself, each read anew, and what may be kept is kept. It fails
// for an interrupt alone.
export const loadProjectReadings = (params: ProjectReadingParams): Promise<BellResult<ProjectCapabilityReadings>> =>
{
  const interruptError: BellError = {
    code: 'build-failed',
    message: 'The reading of what the packages may do was interrupted.',
    fix: `Run \`${CAPABILITIES_COMMAND_TEXT}\` again.`,
  };

  return loadUnlessInterrupted(interruptError, (isInterrupted) => readProjectPackages(params, isInterrupted));
};

export type LockedGraph = {
  packages: LockfileFormat2['packages'];
  // The path packages the project has after the change, also for the graph before it.
  locals: Record<PackageName, LocalPackage>;
  sources: Map<PackageName, LockedSources>;
};

export type LockedGraphReadings = {
  previous: PackageReadings;
  next: PackageReadings;
};

type LockedReadingParams = {
  context: CommandContext;
  commandText: ReviewingCommandText;
  // Whose pin and lock name the toolchain.
  files: InstalledProjectFiles;
  names: PackageName[];
  previous: LockedGraph;
  next: LockedGraph;
  // Counts from the call on, the opening of the toolchain included.
  timeoutSeconds: number;
};

// `bell capabilities` meets the same fault and says itself what mends it, while the running command would read nothing
// again once the lockfile is written.
const buildReadAgainFix = (params: LockedReadingParams): string =>
{
  return `Run \`${CAPABILITIES_COMMAND_TEXT}\` in ${params.files.project.folderPath}, which reads every package again.`;
};

// Why a package cannot be read, whose fix is the one of buildReadAgainFix.
type LockedFault = Pick<BellError, 'code' | 'message'>;

type LockedGraphEntry = {
  name: PackageName;
  entry: LockedPackage;
  locals: LockedGraph['locals'];
};

const loadLockedSource = async (
  params: LockedReadingParams,
  locked: LockedGraphEntry,
): Promise<Result<ProofCrateSource, LockedFault>> =>
{
  if (locked.entry.source === 'path')
  {
    const local = findOwnEntry(locked.locals, locked.name);

    return local === null || local.path !== locked.entry.path
      ? {
        success: false,
        error: {
          code: 'manifest-not-found',
          message: `The project no longer reads ${formatPackageDisplayName(locked.name)} from ${locked.entry.path}.`,
        },
      }
      : {
        success: true,
        value: {
          manifest: local.manifest,
          folderPath: resolve(params.files.project.folderPath, local.path),
          rules: dependencyRules,
        },
      };
  }

  const stored = await loadStoredPackage(params.context.store, {
    name: locked.name,
    version: locked.entry.version,
    integrity: locked.entry.integrity,
  });

  switch (stored.kind)
  {
    case 'loaded':
      return { success: true, value: stored.source };
    case 'unreadable':
      return { success: false, error: stored.error };
    case 'mismatched':
      return { success: false, error: { code: 'manifest-mismatch', message: `${stored.fault}.` } };
  }
};

const loadLockedCrate = async (
  params: LockedReadingParams,
  locked: LockedGraphEntry,
): Promise<Result<ProofCrate, LockedFault>> =>
{
  const source = await loadLockedSource(params, locked);

  return source.success ? loadSourceCrate(source.value) : source;
};

const buildLockedProject = (root: ProofCrate, dependencies: ProofCrate[]): Result<ProofProject, LockedFault> =>
{
  const result = buildProofProject({ root: root, programs: noPackagePrograms, dependencies: dependencies });

  switch (result.kind)
  {
    case 'built':
      return { success: true, value: result.project };
    case 'cycle':
      return { success: false, error: buildCycleError(result.names) };
    case 'package-missing':
    case 'package-unreached':
      return {
        success: false,
        error: {
          code: 'manifest-mismatch',
          message: `The packages below ${formatPackageDisplayName(root.name)} do not fit together: ${
            formatProjectFault(result, 'the lockfile')
          }.`,
        },
      };
  }
};

const loadKeptReadings = async (params: {
  store: PackageStore;
  names: PackageName[];
  sources: LockedGraph['sources'];
}): Promise<Map<PackageName, CapabilityReading>> =>
{
  const readings = new Map<PackageName, CapabilityReading>();

  for (const name of params.names)
  {
    const key = params.sources.get(name)?.key ?? null;
    const reading = key === null ? null : await params.store.loadCapabilityReading(key);

    if (reading !== null)
    {
      readings.set(name, reading);
    }
  }

  return readings;
};

// The packages of the names the graph takes from the registry, with every one settled that needs no compiler: one whose
// reading is kept, and one that cannot be read. Each open one has its project.
const prepareLockedGraph = async (params: LockedReadingParams, graph: LockedGraph): Promise<ReadingGraph> =>
{
  const names = params.names.filter((name) => findRegistryVersion(findOwnEntry(graph.packages, name)) !== null);
  const readAgainFix = buildReadAgainFix(params);
  const started = startPackageReads({
    names: names,
    dependencyNames: new Map(
      listPackageEntries(graph.packages).map(([name, entry]) => [name, entry.dependencies]),
    ),
  });
  const keptReadings = await loadKeptReadings({ store: params.context.store, names: names, sources: graph.sources });
  let reads = settleRead(started, keptReadings);

  const listNamesBelow = (rootName: PackageName): PackageName[] =>
  {
    return [...reads.namesBelow.get(rootName) ?? []];
  };

  const crates = new Map<PackageName, ProofCrate>();

  for (const name of new Set(listOpenNames(reads).flatMap((rootName) => [rootName, ...listNamesBelow(rootName)])))
  {
    const entry = findOwnEntry(graph.packages, name);

    // Without an entry, the project of each package above names it as missing.
    if (entry === null)
    {
      continue;
    }

    const loaded = await loadLockedCrate(params, { name: name, entry: entry, locals: graph.locals });

    if (loaded.success)
    {
      crates.set(name, loaded.value);
    }
    else
    {
      reads = settleFaulty(reads, [name], { ...loaded.error, fix: readAgainFix });
    }
  }

  const projects = new Map<PackageName, ProofProject>();

  for (const rootName of listOpenNames(reads))
  {
    const root = crates.get(rootName);

    if (root === undefined)
    {
      throw new Error(`The open package ${rootName} was not loaded.`);
    }

    const project = buildLockedProject(root, listNamesBelow(rootName).flatMap((name) => crates.get(name) ?? []));

    if (project.success)
    {
      projects.set(rootName, project.value);
    }
    else
    {
      reads = settleFaulty(reads, [rootName], { ...project.error, fix: readAgainFix });
    }
  }

  return {
    reads: reads,
    sources: graph.sources,
    projectName: null,
    getProject: (rootName) =>
    {
      const project = projects.get(rootName);

      if (project === undefined)
      {
        throw new Error(`The open package ${rootName} has no project.`);
      }

      return project;
    },
    getSourcesTexts: (rootCrate) =>
    {
      return buildDependencySourcesTexts({
        name: rootCrate.name,
        version: rootCrate.version,
        commandText: CAPABILITIES_COMMAND_TEXT,
      });
    },
  };
};

const readLockedGraphs = async (
  params: LockedReadingParams,
  isInterrupted: () => boolean,
): Promise<LockedGraphReadings> =>
{
  const bound: ReadingBound = {
    getLeftSeconds: startTimeBound(params.context.now, params.timeoutSeconds),
    overError: {
      code: 'build-failed',
      message: `The time of ${
        formatCount(params.timeoutSeconds, 'second', 'seconds')
      } for reading the changed packages is over.`,
      fix: `Run \`${CAPABILITIES_COMMAND_TEXT}\`, which reads without a bound.`,
    },
    faultFix: buildReadAgainFix(params),
  };
  const previous = await prepareLockedGraph(params, params.previous);
  const next = await prepareLockedGraph(params, params.next);

  const settleBoth = (error: BellError): LockedGraphReadings =>
  {
    return {
      previous: settleEveryOpen(previous.reads, error).settled,
      next: settleEveryOpen(next.reads, error).settled,
    };
  };

  if ([previous, next].every((graph) => findNextRoot(graph.reads) === null))
  {
    return { previous: previous.reads.settled, next: next.reads.settled };
  }

  reportReading(params.context);

  const toolchainRun = await openStoredToolchain({
    context: params.context,
    commandText: params.commandText,
    files: params.files,
    getLeftSeconds: bound.getLeftSeconds,
  });

  if (!toolchainRun.success)
  {
    return settleBoth(bound.getLeftSeconds() <= 0 ? bound.overError : toolchainRun.error);
  }

  const readings = await runReadings(params.context.store, async (workFolderPath): Promise<LockedGraphReadings> =>
  {
    const runs: ReadingRuns = {
      store: params.context.store,
      toolchainRun: toolchainRun.value,
      workFolderPath: workFolderPath,
      isInterrupted: isInterrupted,
      bound: bound,
    };
    // First, since without it the reading of the previous graph says nothing.
    const nextReading = await readOpenPackages(runs, next);
    const previousReads = nextReading.endError === null
      ? (await readOpenPackages(runs, previous)).reads
      : settleEveryOpen(previous.reads, nextReading.endError);

    return { previous: previousReads.settled, next: nextReading.reads.settled };
  });

  return readings.success ? readings.value : settleBoth({ ...readings.error, fix: bound.faultFix });
};

// The kept readings of the names in both graphs, and the compiler only for what the store lacks. It downloads nothing,
// and fails for an interrupt alone.
export const loadLockedReadings = (params: LockedReadingParams): Promise<BellResult<LockedGraphReadings>> =>
{
  const interruptError: BellError = {
    code: 'build-failed',
    message:
      `The reading of what the packages may do was interrupted, and \`${params.commandText}\` wrote no file of the project.`,
    fix: `Run \`${params.commandText}\` again.`,
  };

  return loadUnlessInterrupted(interruptError, (isInterrupted) => readLockedGraphs(params, isInterrupted));
};
