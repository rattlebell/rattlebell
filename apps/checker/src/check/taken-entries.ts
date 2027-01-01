import type { CheckAssignment } from '@rattlebell/contract/check-assignment';
import type { ArtifactEntryPlan } from '@rattlebell/proof-system/artifact-entry-plan';

import type { EntryLeftOutReason } from '../artifact-entry/handed-artifacts.ts';
import type { HandedEntryLoad, PackageHandedEntry } from '../artifact-entry/load-handed-entries.ts';
import type { CheckerLogFacts } from '../checker/log.ts';
import type { ProverJob, ProverReport } from '../prover-job.ts';
import type { ListedCheck } from './listed-check.ts';

import { loadFreeBytesOfDisk } from '@rattlebell/archive/free-disk';
import { cutText } from '@rattlebell/contract/cut-text';
import { findOwnEntry, listPackageEntries } from '@rattlebell/contract/names';
import { attemptSystemCall } from '@rattlebell/contract/system-call';

import { entryLeftOutTexts } from '../artifact-entry/handed-artifacts.ts';
import { loadHandedEntries } from '../artifact-entry/load-handed-entries.ts';
import { buildCheckerHomePaths } from '../checker/user.ts';
import { decideBuiltCratesReport } from '../prover-job.ts';
import { getHandedEntriesMs } from './deadline.ts';
import { attemptEntry, bindFetchToSignal, getHardStopDistance, measureStep } from './listed-check.ts';

// The cause of a discarded proof can list a hundred goals, and the log costs by the byte.
const DISCARDED_REASON_MAX_LENGTH = 16 * 1024;

const buildEntryFacts = (entry: PackageHandedEntry): CheckerLogFacts =>
{
  const facts: CheckerLogFacts = { name: entry.name };

  if (entry.version !== null)
  {
    facts['version'] = entry.version;
  }

  return facts;
};

const logLeftOutEntry = (check: ListedCheck, entry: PackageHandedEntry, reason: EntryLeftOutReason): void =>
{
  check.run.log(reason === 'hash-mismatch' ? 'entry-hash-mismatch' : 'entry-left-out', {
    ...buildEntryFacts(entry),
    reason: entryLeftOutTexts[reason],
  });
};

// Each handed entry, or none, with a line in the log for each, where the tool of the toolchain takes no built crate.
export const listTakeableEntries = async (params: {
  check: ListedCheck;
  assignment: CheckAssignment | null;
  toolchainFolderPath: string;
}): Promise<PackageHandedEntry[]> =>
{
  const { assignment, check } = params;

  if (assignment === null)
  {
    return [];
  }

  const entries = listPackageEntries(assignment.entries).map(([name, handed]): PackageHandedEntry =>
  {
    return { name: name, version: findOwnEntry(assignment.run.dependencies, name), handed: handed };
  });

  if (entries.length === 0)
  {
    return [];
  }

  const isTaking = await check.run.canTakeBuiltCrates(params.toolchainFolderPath);

  if (isTaking.success && isTaking.value)
  {
    return entries;
  }

  for (const entry of entries)
  {
    logLeftOutEntry(check, entry, 'tool-takes-none');
  }

  return [];
};

const loadEntriesInBounds = async (params: {
  check: ListedCheck;
  entries: PackageHandedEntry[];
  plansBelow: ArtifactEntryPlan[];
}): Promise<HandedEntryLoad[]> =>
{
  const { run, signal: hardStopSignal } = params.check;
  const leaveAllOut = (reason: EntryLeftOutReason): HandedEntryLoad[] =>
  {
    return params.entries.map((entry) => ({ entry: entry, outcome: { success: false, error: reason } }));
  };
  const entriesMs = getHandedEntriesMs(getHardStopDistance(params.check));

  if (entriesMs === null)
  {
    return leaveAllOut('out-of-time');
  }

  const freeBytes = await attemptSystemCall(() => loadFreeBytesOfDisk(run.checkerUser.home));

  if (!freeBytes.success)
  {
    return leaveAllOut('no-room');
  }

  const signal = AbortSignal.any([hardStopSignal, AbortSignal.timeout(entriesMs)]);
  const loads = await attemptEntry(async () =>
  {
    const handedLoads = await loadHandedEntries({
      entries: params.entries,
      plansBelow: params.plansBelow,
      entriesFolderPath: buildCheckerHomePaths(run.checkerUser.home).entriesFolderPath,
      // The proof needs the other half for what it builds itself.
      roomBytes: Math.floor(freeBytes.value / 2),
      fetch: bindFetchToSignal(run.fetch, signal),
      signal: signal,
    });

    return { success: true, value: handedLoads };
  });

  return loads.success ? loads.value : leaveAllOut('not-loaded');
};

// A handed entry whose crates the proof takes.
export type TakenEntry = {
  entry: PackageHandedEntry;
  builtCrates: ProverJob['builtCrates'];
};

// Loads the handed entries that fit the plans, and logs each that is left out.
export const takeHandedEntries = async (params: {
  check: ListedCheck;
  entries: PackageHandedEntry[];
  // Of every package below the version under check; null where the check has no plans.
  plansBelow: ArtifactEntryPlan[] | null;
}): Promise<TakenEntry[]> =>
{
  const { check, entries, plansBelow } = params;

  if (entries.length === 0)
  {
    return [];
  }

  if (plansBelow === null)
  {
    for (const entry of entries)
    {
      logLeftOutEntry(check, entry, 'no-crate-list');
    }

    return [];
  }

  const loads = await measureStep(check.run, 'entries', () =>
  {
    return loadEntriesInBounds({ check: check, entries: entries, plansBelow: plansBelow });
  });
  const takenEntries: TakenEntry[] = [];

  for (const { entry, outcome } of loads)
  {
    if (outcome.success)
    {
      takenEntries.push({ entry: entry, builtCrates: outcome.value });
    }
    else
    {
      logLeftOutEntry(check, entry, outcome.error);
    }
  }

  return takenEntries;
};

// What the check says of a proof over these entries, and what the log alone says of one that is thrown away.
export const decideTakenReport = (params: {
  check: ListedCheck;
  takenEntries: TakenEntry[];
  report: ProverReport;
}): ProverReport =>
{
  const { check, report, takenEntries } = params;

  if (takenEntries.length === 0)
  {
    return report;
  }

  if (report.answer.state === 'accepted')
  {
    check.run.log('entries-taken', {
      packages: takenEntries.map(({ entry }) => entry.name),
      count: takenEntries.length,
    });
  }
  else
  {
    if (report.builtCrateMismatch !== null)
    {
      check.run.log('entry-hash-mismatch', { reason: report.builtCrateMismatch });
    }

    check.run.log('proof-discarded', {
      state: report.answer.state,
      cause: report.answer.cause.kind,
      reason: cutText(JSON.stringify(report.answer.cause), DISCARDED_REASON_MAX_LENGTH),
    });
  }

  return decideBuiltCratesReport(report);
};
