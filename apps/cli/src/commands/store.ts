import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { compareVersions } from '@rattlebell/contract/versions';

import type { Command, ReportCommandEvent } from '../command.ts';
import type { LinkedProject, LinkedProjectGone, PackageStore, StoredEntry } from '../lib/store.ts';

import { buildInvalidArgumentsError } from '../command.ts';
import { startCountedActivity } from '../lib/counted-activity.ts';
import { formatCount } from '../lib/format-count.ts';
import { loadCrateLinkTargets } from '../lib/links.ts';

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

type StorePruneRemoval = StorePruneRemovalVersion | StorePruneRemovalRemains;

export type StorePruneResult = {
  isDryRun: boolean;
  // Removed, or with a dry run the ones it would remove, in the order of the plan.
  removals: StorePruneRemoval[];
  freedBytes: number;
  keptVersionCount: number;
  linkedProjectCount: number;
  // The folders of the projects whose record it forgot, or would forget, because the folder is gone.
  forgottenProjectFolderPaths: string[];
};

type StoredEntriesRemovalRemoved = {
  kind: 'removed';
  removals: StorePruneRemoval[];
};

type StoredEntriesRemovalFailed = {
  kind: 'failed';
  // The removals before the failure.
  removals: StorePruneRemoval[];
  error: BellError;
};

type StoredEntriesRemoval = StoredEntriesRemovalRemoved | StoredEntriesRemovalFailed;

type RemovalVerb = 'Removed' | 'Would remove';

type StorePrunePlan = {
  // The versions no link reaches and all remains, ordered by name in code units, then the versions by compareVersions,
  // two archives of one version by their integrities with the folder of none first, then the remains.
  removals: StoredEntry[];
  keptVersionCount: number;
  // The present projects.
  linkedProjectCount: number;
  forgottenProjects: LinkedProjectGone[];
};

const PRUNE_ACTION = 'prune';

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

const toStorePruneRemoval = (entry: StoredEntry, sizeBytes: number): StorePruneRemoval =>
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
  const removals: StorePruneRemoval[] = [];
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

    if (!params.isDryRun)
    {
      const deleted = await params.store.deleteStoredEntry(entry);

      if (!deleted.success)
      {
        return { kind: 'failed', removals: removals, error: deleted.error };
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

const formatRemovalLine = (removal: StorePruneRemoval, verb: RemovalVerb): string =>
{
  return `${verb} ${formatRemovalSubject(removal)}, ${removal.sizeBytes} bytes.`;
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

  const removalLines = params.removalsBefore.map((removal) => formatRemovalLine(removal, 'Removed'));
  const freedLine = `Freed ${sumRemovalBytes(params.removalsBefore)} bytes before the failure.`;

  return {
    code: params.error.code,
    message: [params.error.message, ...removalLines, freedLine].join('\n'),
    fix: params.error.fix,
  };
};

const formatKeptLine = (result: StorePruneResult): string =>
{
  const versions = formatCount(result.keptVersionCount, 'version', 'versions');
  const projects = formatCount(result.linkedProjectCount, 'project links', 'projects link');

  return `Kept ${versions} that ${projects} to.`;
};

const formatSummaryLine = (result: StorePruneResult): string =>
{
  if (result.removals.length === 0)
  {
    return `The store holds no package that no project links to. ${formatKeptLine(result)}`;
  }

  if (result.isDryRun)
  {
    return `Would free ${result.freedBytes} bytes; removed nothing. ${formatKeptLine(result)}`;
  }

  return `Freed ${result.freedBytes} bytes. ${formatKeptLine(result)}`;
};

export const storeCommand: Command<'store', StorePruneResult> = {
  run: async (input, context) =>
  {
    if (input.positionals.length !== 1 || input.positionals[0] !== PRUNE_ACTION)
    {
      const received = input.positionals.length === 0 ? 'none' : input.positionals.join(' ');

      return {
        success: false,
        error: buildInvalidArgumentsError(
          { name: 'store', description: commandCatalogue.store },
          `bell store takes one action, ${PRUNE_ACTION}, but got: ${received}.`,
        ),
      };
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
  text: (result) =>
  {
    const removalVerb = result.isDryRun ? 'Would remove' : 'Removed';
    const forgetVerb = result.isDryRun ? 'Would forget' : 'Forgot';
    const removalLines = result.removals.map((removal) => formatRemovalLine(removal, removalVerb));
    const forgetLines = result.forgottenProjectFolderPaths.map((projectFolderPath) =>
    {
      return `${forgetVerb} the project ${projectFolderPath}, whose folder is gone.`;
    });

    return [...removalLines, ...forgetLines, formatSummaryLine(result)].join('\n');
  },
};
