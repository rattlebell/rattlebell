import type { CapabilityReading } from '@rattlebell/contract/capabilities';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedPackage, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { Integrity } from '@rattlebell/contract/versions';
import type { ProofPackage } from '@rattlebell/proof-system/proof-project';
import type {
  FunctionsOutcome,
  InstalledToolchain,
  ProofCrate,
  ProofProject,
} from '@rattlebell/proof-system/proof-system';

import { resolve } from 'node:path';

import { buildCapabilityReading } from '@rattlebell/contract/capabilities';
import { findOwnEntry, formatPackageDisplayName, listPackageEntries } from '@rattlebell/contract/names';
import { noPackagePrograms } from '@rattlebell/proof-system/package-programs';
import { buildProofProject, getRootCrate } from '@rattlebell/proof-system/proof-project';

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
import { loadStoredPackage } from '../lib/stored-package.ts';
import { startTimeBound, toWholeSeconds } from '../lib/time-bound.ts';
import { runInNewWorkFolder } from '../lib/work-folder.ts';
import {
  findNextRoot,
  listOpenNames,
  settleEveryOpen,
  settleFaulty,
  settleRead,
  startPackageReads,
} from '../resolve/capabilities/package-reads.ts';
import { buildCycleError, buildDependencyProofProject, formatProjectFault } from '../resolve/proof-project.ts';
import { buildDependencySourcesTexts, buildProjectSourcesTexts, buildRejectedSourcesError } from './project-build.ts';
import { CAPABILITIES_COMMAND_TEXT, openStoredToolchain } from './project-run.ts';

// A dot name, which no package name can take, so it never meets a folder of the package store.
const WORK_FOLDER_PREFIX = '.capability-run-';

const reportReading = (context: CommandContext): void =>
{
  context.report({ kind: 'activity', label: 'Reading what the packages may do', progress: null });
};

// What each run of the compiler shares, whichever graph its packages are of.
type ReadingRuns = {
  store: PackageStore;
  toolchainRun: ToolchainRun<InstalledToolchain>;
  // One folder for all of them: the proof system writes the project of each run anew.
  workFolderPath: string;
  // null for runs without a bound.
  getLeftSeconds: (() => number) | null;
};

// The packages of one graph, a part of which may be settled already.
type ReadingGraph = {
  reads: PackageReads;
  sources: Map<PackageName, LockedSources>;
  getProject: (rootName: PackageName) => ProofProject;
  // Where the compiler rejects the project of this root.
  getSourcesTexts: (rootCrate: ProofCrate) => SourcesTexts;
};

type RunsEndTimedOut = {
  kind: 'timed-out';
};

// By the machine, the toolchain, or an answer nobody can read, which says nothing about the packages.
type RunsEndFailed = {
  kind: 'failed';
  error: BellError;
};

// Why no further run would answer.
type RunsEnd = RunsEndTimedOut | RunsEndFailed;

type GraphReading = {
  // With each package settled where end is null.
  reads: PackageReads;
  end: RunsEnd | null;
  // Of the sources of each run that answered, by the root of the run.
  proofInputDigests: Map<PackageName, Integrity>;
};

// By each package of the run, also one without a function. A function of any other crate may be of each of them, and an
// empty reading would hide it, so the answer says nothing then.
const groupReadings = (
  project: ProofProject,
  functions: Extract<FunctionsOutcome, { kind: 'loaded'; }>['functions'],
): BellResult<Map<PackageName, CapabilityReading>> =>
{
  const stray = functions.find((entry) => project.crates.every((crate) => crate.name !== entry.crateName));

  if (stray !== undefined)
  {
    return {
      success: false,
      error: {
        code: 'build-failed',
        message: `The compiler names a function of ${
          formatPackageDisplayName(stray.crateName)
        }, which is no package it was to read.`,
        fix: 'Report this message to the maintainers of rattlebell.',
      },
    };
  }

  return {
    success: true,
    value: new Map(project.crates.map((crate) =>
    {
      return [crate.name, buildCapabilityReading(functions.filter((entry) => entry.crateName === crate.name))];
    })),
  };
};

const keepReadings = async (
  store: PackageStore,
  sources: ReadingGraph['sources'],
  readings: Map<PackageName, CapabilityReading>,
): Promise<void> =>
{
  for (const [name, reading] of readings)
  {
    const key = sources.get(name)?.key ?? null;

    if (key !== null)
    {
      // One that could not be kept is read again the next time.
      await store.saveCapabilityReading(key, reading);
    }
  }
};

// Reads one root after the other until each package is settled, or until no further run would answer.
const readOpenPackages = async (runs: ReadingRuns, graph: ReadingGraph): Promise<GraphReading> =>
{
  const proofInputDigests: GraphReading['proofInputDigests'] = new Map();
  let reads = graph.reads;

  const endRuns = (end: RunsEnd): GraphReading =>
  {
    return { reads: reads, end: end, proofInputDigests: proofInputDigests };
  };

  for (let rootName = findNextRoot(reads); rootName !== null; rootName = findNextRoot(reads))
  {
    const leftSeconds = runs.getLeftSeconds === null ? null : runs.getLeftSeconds();

    if (leftSeconds !== null && leftSeconds <= 0)
    {
      return endRuns({ kind: 'timed-out' });
    }

    const project = graph.getProject(rootName);
    const outcome = await runs.toolchainRun.proofSystem.loadFunctions({
      ...runs.toolchainRun.run,
      project: project,
      workFolderPath: runs.workFolderPath,
      timeoutSeconds: leftSeconds === null ? null : toWholeSeconds(leftSeconds),
    });

    if (!outcome.success)
    {
      return endRuns({ kind: 'failed', error: outcome.error });
    }

    switch (outcome.value.kind)
    {
      case 'loaded':
      {
        const readings = groupReadings(project, outcome.value.functions);

        if (!readings.success)
        {
          return endRuns({ kind: 'failed', error: readings.error });
        }

        await keepReadings(runs.store, graph.sources, readings.value);
        proofInputDigests.set(rootName, outcome.value.proofInputDigest);
        reads = settleRead(reads, readings.value);
        break;
      }
      case 'sources-rejected':
      {
        const error = buildRejectedSourcesError({
          ...graph.getSourcesTexts(getRootCrate(project)),
          errors: outcome.value.errors,
        });
        const rejectedNames = outcome.value.errors.map((sourceError) => sourceError.crateName);

        reads = settleFaulty(reads, [rootName, ...rejectedNames], error);
        break;
      }
      case 'timed-out':
        return endRuns({ kind: 'timed-out' });
    }
  }

  return { reads: reads, end: null, proofInputDigests: proofInputDigests };
};

// In a throwaway folder, since what a kept one holds could change an answer.
const runReadings = <T>(
  store: PackageStore,
  read: (workFolderPath: string) => Promise<T>,
): Promise<BellResult<T>> =>
{
  return runInNewWorkFolder({
    parentFolderPath: store.rootFolderPath,
    prefix: WORK_FOLDER_PREFIX,
    run: async (workFolderPath) =>
    {
      return { success: true, value: await read(workFolderPath) };
    },
    // It harms nothing, and the sweep of a later reading takes it.
    reportLeftover: () => null,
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
    getProject: (rootName) =>
    {
      // The project as it is, so the digest of its sources is the one of a proof.
      return rootName === projectName
        ? project
        : buildDependencyProofProject(project, { name: rootName, programs: noPackagePrograms });
    },
    getSourcesTexts: (rootCrate) =>
    {
      return rootCrate.name === projectName
        ? buildProjectSourcesTexts(CAPABILITIES_COMMAND_TEXT)
        : buildDependencySourcesTexts({
          name: rootCrate.name,
          version: rootCrate.version,
          command: { text: CAPABILITIES_COMMAND_TEXT },
        });
    },
  };
};

const getUnboundedEndError = (end: RunsEnd): BellError =>
{
  switch (end.kind)
  {
    case 'timed-out':
      throw new Error('A run without a timeout was stopped by one.');
    case 'failed':
      return end.error;
  }
};

// Every package of an installed project and the project itself, each read anew, and what may be kept is kept.
export const readProjectCapabilities = async (params: {
  context: CommandContext;
  opened: OpenedBuildRun;
  // Of the lockfile of the project.
  sources: Map<PackageName, LockedSources>;
}): Promise<ProjectCapabilityReadings> =>
{
  const { project } = params.opened.run;
  const { store } = params.context;
  const graph = buildProjectGraph(project, params.sources);

  reportReading(params.context);

  const reading = await runReadings(store, (workFolderPath) =>
  {
    return readOpenPackages(
      { store: store, toolchainRun: params.opened, workFolderPath: workFolderPath, getLeftSeconds: null },
      graph,
    );
  });

  if (!reading.success)
  {
    return { readings: settleEveryOpen(graph.reads, reading.error).settled, proofInputDigest: null };
  }

  const { reads, end, proofInputDigests } = reading.value;

  return {
    readings: (end === null ? reads : settleEveryOpen(reads, getUnboundedEndError(end))).settled,
    proofInputDigest: proofInputDigests.get(getRootCrate(project).name) ?? null,
  };
};

export type LockedGraph = {
  packages: LockfileFormat2['packages'];
  // The path packages of the graph.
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

const loadLockedPackage = async (params: LockedReadingParams, locked: {
  name: PackageName;
  entry: LockedPackage;
  locals: LockedGraph['locals'];
}): Promise<BellResult<ProofPackage>> =>
{
  const { name, entry } = locked;

  if (entry.source === 'path')
  {
    const local = findOwnEntry(locked.locals, name);

    return local === null
      ? {
        success: false,
        error: {
          code: 'manifest-not-found',
          message: `The project no longer reads ${formatPackageDisplayName(name)} from ${entry.path}.`,
          fix: buildReadAgainFix(params),
        },
      }
      : {
        success: true,
        value: { manifest: local.manifest, folderPath: resolve(params.files.project.folderPath, local.path) },
      };
  }

  const stored = await loadStoredPackage(params.context.store, {
    name: name,
    version: entry.version,
    integrity: entry.integrity,
  });

  switch (stored.kind)
  {
    case 'loaded':
      return { success: true, value: stored.proofPackage };
    case 'unreadable':
      return { success: false, error: { ...stored.error, fix: buildReadAgainFix(params) } };
    case 'mismatched':
      return {
        success: false,
        error: { code: 'manifest-mismatch', message: `${stored.fault}.`, fix: buildReadAgainFix(params) },
      };
  }
};

const buildLockedProject = (
  params: LockedReadingParams,
  root: { name: PackageName; packages: ProofPackage[]; },
): BellResult<ProofProject> =>
{
  const result = buildProofProject({ rootName: root.name, packages: root.packages, programs: noPackagePrograms });

  switch (result.kind)
  {
    case 'built':
      return { success: true, value: result.project };
    case 'cycle':
      return { success: false, error: { ...buildCycleError(result.names), fix: buildReadAgainFix(params) } };
    case 'package-missing':
    case 'package-unreached':
      return {
        success: false,
        error: {
          code: 'manifest-mismatch',
          message: `The packages below ${formatPackageDisplayName(root.name)} do not fit together: ${
            formatProjectFault(result, 'the lockfile')
          }.`,
          fix: buildReadAgainFix(params),
        },
      };
  }
};

const loadKeptReadings = async (
  store: PackageStore,
  names: PackageName[],
  sources: LockedGraph['sources'],
): Promise<Map<PackageName, CapabilityReading>> =>
{
  const readings = new Map<PackageName, CapabilityReading>();

  for (const name of names)
  {
    const key = sources.get(name)?.key ?? null;
    const reading = key === null ? null : await store.loadCapabilityReading(key);

    if (reading !== null)
    {
      readings.set(name, reading);
    }
  }

  return readings;
};

// The packages of the names the graph holds, with every one settled that needs no compiler: one whose reading is kept,
// and one that cannot be read. Each open one has its project.
const prepareLockedGraph = async (params: LockedReadingParams, graph: LockedGraph): Promise<ReadingGraph> =>
{
  const names = params.names.filter((name) => findOwnEntry(graph.packages, name) !== null);
  const started = startPackageReads({
    names: names,
    dependencyNames: new Map(
      listPackageEntries(graph.packages).map(([name, entry]) => [name, entry.dependencies]),
    ),
  });
  let reads = settleRead(started, await loadKeptReadings(params.context.store, names, graph.sources));

  const listNamesOfRun = (rootName: PackageName): PackageName[] =>
  {
    return [rootName, ...reads.namesBelow.get(rootName) ?? []];
  };

  const proofPackages = new Map<PackageName, ProofPackage>();

  for (const name of new Set(listOpenNames(reads).flatMap(listNamesOfRun)))
  {
    const entry = findOwnEntry(graph.packages, name);

    // Without an entry, the project of each package above names it as missing.
    if (entry === null)
    {
      continue;
    }

    const loaded = await loadLockedPackage(params, { name: name, entry: entry, locals: graph.locals });

    if (loaded.success)
    {
      proofPackages.set(name, loaded.value);
    }
    else
    {
      reads = settleFaulty(reads, [name], loaded.error);
    }
  }

  const projects = new Map<PackageName, ProofProject>();

  for (const rootName of listOpenNames(reads))
  {
    const project = buildLockedProject(params, {
      name: rootName,
      packages: listNamesOfRun(rootName).flatMap((name) => proofPackages.get(name) ?? []),
    });

    if (project.success)
    {
      projects.set(rootName, project.value);
    }
    else
    {
      reads = settleFaulty(reads, [rootName], project.error);
    }
  }

  return {
    reads: reads,
    sources: graph.sources,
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
        command: { text: CAPABILITIES_COMMAND_TEXT },
      });
    },
  };
};

const buildBoundedEndError = (params: LockedReadingParams, end: RunsEnd): BellError =>
{
  switch (end.kind)
  {
    case 'timed-out':
      return {
        code: 'build-failed',
        message: `The time of ${
          formatCount(params.timeoutSeconds, 'second', 'seconds')
        } for reading the changed packages is over.`,
        fix: `Run \`${CAPABILITIES_COMMAND_TEXT}\`, which reads without a bound.`,
      };
    case 'failed':
      return { ...end.error, fix: buildReadAgainFix(params) };
  }
};

// The kept readings of the names in both graphs, and the compiler only for what the store lacks. It downloads nothing.
export const loadLockedReadings = async (params: LockedReadingParams): Promise<LockedGraphReadings> =>
{
  const getLeftSeconds = startTimeBound(params.context.now, params.timeoutSeconds);
  const { store } = params.context;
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
  });

  if (!toolchainRun.success)
  {
    return settleBoth(toolchainRun.error);
  }

  const readings = await runReadings(store, async (workFolderPath): Promise<LockedGraphReadings> =>
  {
    const runs: ReadingRuns = {
      store: store,
      toolchainRun: toolchainRun.value,
      workFolderPath: workFolderPath,
      getLeftSeconds: getLeftSeconds,
    };
    // First, since without it the reading of the previous graph says nothing.
    const nextReading = await readOpenPackages(runs, next);
    const previousReading = nextReading.end === null
      ? await readOpenPackages(runs, previous)
      : { reads: previous.reads, end: nextReading.end };

    const settleRest = (reading: Pick<GraphReading, 'reads' | 'end'>): PackageReadings =>
    {
      return reading.end === null
        ? reading.reads.settled
        : settleEveryOpen(reading.reads, buildBoundedEndError(params, reading.end)).settled;
    };

    return { previous: settleRest(previousReading), next: settleRest(nextReading) };
  });

  return readings.success
    ? readings.value
    : settleBoth(buildBoundedEndError(params, { kind: 'failed', error: readings.error }));
};
