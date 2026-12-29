import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { Integrity, Version } from '@rattlebell/contract/versions';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { compareVersions } from '@rattlebell/contract/versions';

import type { Command, CommandContext, ReportCommandEvent } from '../command.ts';
import type { LinkedProject, LinkedProjectGone, PackageStore, StoredEntry } from '../lib/store.ts';
import type { Block } from '../output/blocks.ts';

import { startCountedActivity } from '../lib/counted-activity.ts';
import { formatByteSize } from '../lib/format-byte-size.ts';
import { formatCount } from '../lib/format-count.ts';
import { loadCrateLinkTargets } from '../lib/links.ts';
import { deleteStoredProgram, planProgramPrune } from '../lib/program-prune.ts';
import { buildAside, buildNext, buildStatus, shouldShowDetail } from '../output/blocks.ts';

type StorePruneRemovalVersion = {
  kind: 'version';
  name: PackageName;
  version: Version;
  sizeBytes: number;
};

type StorePruneRemovalRemains = {
  kind: 'remains';
  name: PackageName;
  sizeBytes: number;
};

type ProgramRemoval = {
  kind: 'program';
  name: ProgramName;
  integrity: Integrity;
  sizeBytes: number;
};

type PackageRemoval = StorePruneRemovalVersion | StorePruneRemovalRemains;
type StorePruneRemoval = PackageRemoval | ProgramRemoval;

type ProgramPruneResult = {
  isDryRun: boolean;
  totalBytes: number;
  keptBytes: number;
  keptProgramCount: number;
  removals: ProgramRemoval[];
  freedBytes: number;
};

export type StorePruneResult = ProgramPruneResult | PackagePruneResult;

type PackagePruneResult = {
  isDryRun: boolean;
  // Removed, or with a dry run the ones it would remove, in the order of the plan.
  removals: PackageRemoval[];
  freedBytes: number;
  keptVersionCount: number;
  linkedProjectCount: number;
  // The folders of the projects whose record it forgot, or would forget, because the folder is gone.
  forgottenProjectFolderPaths: string[];
};

type StoredEntriesRemovalRemoved = {
  kind: 'removed';
  removals: PackageRemoval[];
};

type StoredEntriesRemovalFailed = {
  kind: 'failed';
  // The removals before the failure.
  removals: PackageRemoval[];
  error: BellError;
};

type StoredEntriesRemoval = StoredEntriesRemovalRemoved | StoredEntriesRemovalFailed;

type StorePrunePlan = {
  // The versions no link reaches and all remains, ordered by name in code units, then the versions by compareVersions,
  // two archives of one version by their integrities with the folder of none first, then the remains.
  removals: StoredEntry[];
  keptVersionCount: number;
  // The present projects.
  linkedProjectCount: number;
  forgottenProjects: LinkedProjectGone[];
};

const compareStoredEntries = (left: StoredEntry, right: StoredEntry): number =>
{
  const byName = compareCodeUnits(left.name, right.name);

  if (byName !== 0)
  {
    return byName;
  }

  if (left.kind === 'version' && right.kind === 'version')
  {
    const byVersion = compareVersions(left.version, right.version);

    return byVersion !== 0 ? byVersion : compareCodeUnits(left.integrity ?? '', right.integrity ?? '');
  }

  if (left.kind === 'remains' && right.kind === 'remains')
  {
    return compareCodeUnits(left.folderName, right.folderName);
  }

  return left.kind === 'version' ? -1 : 1;
};

// The shell made the folder paths and the target paths canonical with realpath, so equal folders are equal values.
export const planStorePrune = (params: {
  storedEntries: StoredEntry[];
  linkedProjects: LinkedProject[];
  // The realpaths that the links of the present projects reach.
  linkTargetPaths: string[];
}): StorePrunePlan =>
{
  const linkTargetPaths = new Set(params.linkTargetPaths);
  const removals = params.storedEntries.filter((entry) =>
  {
    return entry.kind === 'remains' || !linkTargetPaths.has(entry.realFolderPath);
  });
  const versionCount = params.storedEntries.filter((entry) => entry.kind === 'version').length;
  const removedVersionCount = removals.filter((entry) => entry.kind === 'version').length;
  const forgottenProjects = params.linkedProjects.filter((project): project is LinkedProjectGone =>
  {
    return project.kind === 'gone';
  });

  return {
    removals: removals.toSorted(compareStoredEntries),
    keptVersionCount: versionCount - removedVersionCount,
    linkedProjectCount: params.linkedProjects.length - forgottenProjects.length,
    forgottenProjects: forgottenProjects,
  };
};

const loadLinkTargetPaths = async (linkedProjects: LinkedProject[]): Promise<BellResult<string[]>> =>
{
  const targetPaths: string[] = [];

  for (const project of linkedProjects)
  {
    if (project.kind === 'gone')
    {
      continue;
    }

    const projectTargetPaths = await loadCrateLinkTargets(project.projectFolderPath);

    if (!projectTargetPaths.success)
    {
      return projectTargetPaths;
    }

    targetPaths.push(...projectTargetPaths.value.map((target) => target.realPath));
  }

  return { success: true, value: targetPaths };
};

const toStorePruneRemoval = (entry: StoredEntry, sizeBytes: number): PackageRemoval =>
{
  switch (entry.kind)
  {
    case 'version':
    {
      return { kind: 'version', name: entry.name, version: entry.version, sizeBytes: sizeBytes };
    }
    case 'remains':
    {
      return { kind: 'remains', name: entry.name, sizeBytes: sizeBytes };
    }
  }
};

// Stops at the first failure, so each entry before it is removed whole and none after it is touched; a failure carries
// the removals before it.
const removeStoredEntries = async (params: {
  store: PackageStore;
  entries: StoredEntry[];
  isDryRun: boolean;
  report: ReportCommandEvent;
}): Promise<StoredEntriesRemoval> =>
{
  const removals: PackageRemoval[] = [];
  const countRemovedEntry = startCountedActivity({
    report: params.report,
    label: params.isDryRun ? 'Measuring packages' : 'Removing packages',
    total: params.entries.length,
  });

  for (const entry of params.entries)
  {
    const sizeBytes = await params.store.measureStoredEntry(entry);

    if (!sizeBytes.success)
    {
      return { kind: 'failed', removals: removals, error: sizeBytes.error };
    }

    if (sizeBytes.value === null)
    {
      countRemovedEntry();
      continue;
    }

    if (!params.isDryRun)
    {
      const deleted = await params.store.deleteStoredEntry(entry);

      if (!deleted.success)
      {
        return { kind: 'failed', removals: removals, error: deleted.error };
      }

      if (deleted.value === 'gone')
      {
        countRemovedEntry();
        continue;
      }
    }

    removals.push(toStorePruneRemoval(entry, sizeBytes.value));
    countRemovedEntry();
  }

  return { kind: 'removed', removals: removals };
};

const deleteForgottenProjects = async (params: {
  store: PackageStore;
  projects: LinkedProjectGone[];
}): Promise<BellResult<null>> =>
{
  for (const project of params.projects)
  {
    const deleted = await params.store.deleteLinkedProject(project);

    if (!deleted.success)
    {
      return deleted;
    }
  }

  return { success: true, value: null };
};

const formatRemovalSubject = (removal: StorePruneRemoval): string =>
{
  if (removal.kind === 'program')
  {
    return `${removal.name} ${removal.integrity}`;
  }

  const displayName = formatPackageDisplayName(removal.name);

  switch (removal.kind)
  {
    case 'version':
    {
      return `${displayName} ${removal.version}`;
    }
    case 'remains':
    {
      return `the remains of an interrupted prune in ${displayName}`;
    }
  }
};

const formatRemovalLine = (removal: StorePruneRemoval): string =>
{
  return `Removed ${formatRemovalSubject(removal)}, ${formatByteSize(removal.sizeBytes)}.`;
};

const sumRemovalBytes = (removals: StorePruneRemoval[]): number =>
{
  return removals.reduce((total, removal) => total + removal.sizeBytes, 0);
};

// The error extended by what the prune removed before it, so a failed prune still says what is gone.
const buildPruneFailureError = (params: {
  error: BellError;
  removalsBefore: StorePruneRemoval[];
}): BellError =>
{
  if (params.removalsBefore.length === 0)
  {
    return {
      code: params.error.code,
      message: `${params.error.message}\nThe prune removed nothing before the failure.`,
      fix: params.error.fix,
    };
  }

  const removalLines = params.removalsBefore.map(formatRemovalLine);
  const freedLine = `Freed ${formatByteSize(sumRemovalBytes(params.removalsBefore))} before the failure.`;

  return {
    code: params.error.code,
    message: [params.error.message, ...removalLines, freedLine].join('\n'),
    fix: params.error.fix,
  };
};

const formatKeptText = (result: StorePruneResult): string =>
{
  if ('keptBytes' in result)
  {
    const kept = formatCount(result.keptProgramCount, 'program', 'programs');

    return `Kept ${kept} (${formatByteSize(result.keptBytes)}) of ${
      formatByteSize(result.totalBytes)
    } in the program store`;
  }

  const versions = formatCount(result.keptVersionCount, 'version', 'versions');
  const projects = formatCount(result.linkedProjectCount, 'project links', 'projects link');

  return `Kept ${versions} that ${projects} to`;
};

const buildSummaryBlock = (result: StorePruneResult): Block =>
{
  const lines = [buildAside(formatKeptText(result))];

  if (result.removals.length === 0)
  {
    const title = 'keptBytes' in result
      ? 'The program store holds nothing to remove'
      : 'The store holds nothing to remove';

    return buildStatus({ state: 'done', title: title, lines: lines });
  }

  const entries = 'keptBytes' in result
    ? formatCount(result.removals.length, 'program', 'programs')
    : formatCount(result.removals.length, 'package', 'packages');
  const size = formatByteSize(result.freedBytes);

  const title = result.isDryRun
    ? `A prune would remove ${entries} and free ${size}`
    : `Removed ${entries}, freed ${size}`;

  return buildStatus({ state: 'done', title: title, lines: lines });
};

const buildRemovalTable = (removals: StorePruneRemoval[]): Block =>
{
  const rows = removals.map((removal) => [formatRemovalSubject(removal), formatByteSize(removal.sizeBytes)]);

  return { kind: 'table', header: null, rows: rows };
};

const listForgottenBlocks = (result: PackagePruneResult): Block[] =>
{
  const paths = result.forgottenProjectFolderPaths;

  if (paths.length === 0)
  {
    return [];
  }

  const projects = formatCount(paths.length, 'project whose folder is gone', 'projects whose folders are gone');

  return [
    buildStatus({
      state: 'done',
      title: `${result.isDryRun ? 'It would forget' : 'Forgot'} ${projects}`,
      lines: paths,
    }),
  ];
};

const prunePrograms = async (context: CommandContext, isDryRun: boolean): Promise<BellResult<ProgramPruneResult>> =>
{
  context.report({ kind: 'activity', label: 'Checking stored programs', progress: null });

  const plan = await planProgramPrune(context);

  if (!plan.success)
  {
    return plan;
  }

  const removals: ProgramRemoval[] = [];
  const count = startCountedActivity({
    report: context.report,
    label: isDryRun ? 'Listing programs' : 'Removing programs',
    total: plan.value.removals.length,
  });

  for (const program of plan.value.removals)
  {
    if (!isDryRun)
    {
      const removed = await deleteStoredProgram(program);

      if (!removed.success)
      {
        return {
          success: false,
          error: buildPruneFailureError({ error: removed.error, removalsBefore: removals }),
        };
      }
    }

    removals.push({ kind: 'program', name: program.name, integrity: program.integrity, sizeBytes: program.stats.size });
    count();
  }

  const freedBytes = sumRemovalBytes(removals);

  return {
    success: true,
    value: {
      isDryRun: isDryRun,
      totalBytes: plan.value.keptBytes + freedBytes,
      keptBytes: plan.value.keptBytes,
      keptProgramCount: plan.value.keptProgramCount,
      removals: removals,
      freedBytes: freedBytes,
    },
  };
};

export const storePruneCommand: Command<'store prune', StorePruneResult> = {
  run: async (input, context) =>
  {
    if (input.options.programs)
    {
      // Preview is a read-only snapshot. For deletion, exclude both global changes and bell x from planning through unlink.
      return input.options['dry-run']
        ? prunePrograms(context, true)
        : context.keptPrograms.runExclusively(() =>
          context.programs.runWithPrograms('prune', () => prunePrograms(context, false))
        );
    }

    context.report({ kind: 'activity', label: 'Reading the store', progress: null });

    // First, so a version an install adds after this listing is never considered.
    const storedEntries = await context.store.loadStoredEntries();

    if (!storedEntries.success)
    {
      return storedEntries;
    }

    const linkedProjects = await context.store.loadLinkedProjects();

    if (!linkedProjects.success)
    {
      return linkedProjects;
    }

    const linkTargetPaths = await loadLinkTargetPaths(linkedProjects.value);

    if (!linkTargetPaths.success)
    {
      return linkTargetPaths;
    }

    const plan = planStorePrune({
      storedEntries: storedEntries.value,
      linkedProjects: linkedProjects.value,
      linkTargetPaths: linkTargetPaths.value,
    });
    const isDryRun = input.options['dry-run'];
    const removals = await removeStoredEntries({
      store: context.store,
      entries: plan.removals,
      isDryRun: isDryRun,
      report: context.report,
    });

    // The records of the gone projects stay for the next prune.
    if (removals.kind === 'failed')
    {
      // The removals of a dry run are only planned.
      const removalsBefore = isDryRun ? [] : removals.removals;

      return {
        success: false,
        error: buildPruneFailureError({ error: removals.error, removalsBefore: removalsBefore }),
      };
    }

    if (!isDryRun)
    {
      const forgotten = await deleteForgottenProjects({ store: context.store, projects: plan.forgottenProjects });

      if (!forgotten.success)
      {
        return {
          success: false,
          error: buildPruneFailureError({ error: forgotten.error, removalsBefore: removals.removals }),
        };
      }
    }

    return {
      success: true,
      value: {
        isDryRun: isDryRun,
        removals: removals.removals,
        freedBytes: sumRemovalBytes(removals.removals),
        keptVersionCount: plan.keptVersionCount,
        linkedProjectCount: plan.linkedProjectCount,
        forgottenProjectFolderPaths: plan.forgottenProjects.map((project) => project.projectFolderPath),
      },
    };
  },
  blocks: (result, reader) =>
  {
    // A dry run is there to say which, a prune how much.
    const listsRemovals = result.isDryRun || shouldShowDetail(reader);
    const command = 'keptBytes' in result ? 'store prune --programs' : 'store prune';

    return [
      buildSummaryBlock(result),
      ...(listsRemovals ? [buildRemovalTable(result.removals)] : []),
      ...('keptBytes' in result ? [] : listForgottenBlocks(result)),
      ...(result.isDryRun && result.removals.length > 0 ? [buildNext({ command: command, text: null })] : []),
    ];
  },
};
