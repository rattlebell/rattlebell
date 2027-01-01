import type { ChildProcessTimeout } from '@rattlebell/child-process/child-process';
import type { CheckAssignment } from '@rattlebell/contract/check-assignment';
import type { CheckRun } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';
import type { ArtifactEntryPlan } from '@rattlebell/proof-system/artifact-entry-plan';

import type { CheckerLogEvent } from '../checker/log.ts';
import type { ConfinedRun, ConfinedRunFault, ProverReport } from '../prover-job.ts';
import type { EntryPlanning, ListedCheck } from './listed-check.ts';
import type { CheckedVersion } from './versions.ts';

import { collectResults } from '@rattlebell/contract/errors';
import { listPackageNames } from '@rattlebell/contract/names';
import { buildCompilerArchiveKey } from '@rattlebell/contract/registry-layout';
import { buildTimedOutAnswer } from '@rattlebell/contract/reported-text';

import { planCheckEntries } from '../artifact-entry/plan-check-entry.ts';
import { buildCheckerHomePaths, createCheckerFoldersAnew, runAsCheckerUser } from '../checker/user.ts';
import {
  buildAnswerReport,
  buildNoVerdictReport,
  decideProverReport,
  parseCrateList,
  readCrateListLine,
} from '../prover-job.ts';
import { prepareToolchainFolder } from '../toolchain-folder.ts';
import { getHandedCrateListTimeout, getOwnCrateListTimeout, getProverTimeout } from './deadline.ts';
import {
  attemptEntry,
  bindFetchToSignal,
  getHardStopDistance,
  measureStep,
  NO_ENTRY_TIME_REASON,
} from './listed-check.ts';
import { loadAssignment } from './load-assignment.ts';
import { prepareProverInput, replaceProverJob } from './prover-input.ts';
import { decideTakenReport, listTakeableEntries, takeHandedEntries } from './taken-entries.ts';
import { buildCheckCombination, listCheckedVersions } from './versions.ts';

// null for a check without an assignment, which then asks the registry for its run.
const loadCheckAssignment = async (check: ListedCheck): Promise<Result<CheckAssignment | null, string>> =>
{
  const { assignmentUrl } = check.run.environment;

  return assignmentUrl === null
    ? { success: true, value: null }
    : loadAssignment(bindFetchToSignal(check.run.fetch, check.signal), assignmentUrl);
};

const loadListedRun = async (check: ListedCheck): Promise<Result<CheckRun, string>> =>
{
  const checkRun = await check.packageSource.loadCheckRun(check.run.environment);

  return checkRun.success
    ? checkRun
    : { success: false, error: `the registry answered the check with the error ${checkRun.error.code}` };
};

const loadCheckedVersions = async (
  check: ListedCheck,
  assignment: CheckAssignment | null,
): Promise<Result<CheckedVersion[], string>> =>
{
  // The registry can list another run by now than the one the assignment is of.
  const checkRun = assignment === null ? await loadListedRun(check) : { success: true as const, value: assignment.run };

  if (!checkRun.success)
  {
    return checkRun;
  }

  const combination = buildCheckCombination(check.run.environment, checkRun.value);

  if (!combination.success)
  {
    return combination;
  }

  const packages = collectResults(
    await Promise.all(listPackageNames(combination.value).map((name) => check.packageSource.loadPackage(name))),
  );

  if (!packages.success)
  {
    return {
      success: false,
      error: `the registry answered a package of the check with the error ${packages.error.code}`,
    };
  }

  return listCheckedVersions({ combination: combination.value, packages: packages.value });
};

type ConfinedCommandName = 'list-crates' | 'prove';

const stderrEvents: Record<ConfinedCommandName, CheckerLogEvent> = {
  'list-crates': 'crate-list-stderr',
  prove: 'prover-stderr',
};

// Starts this program again as the checker user over the job, and ends every process of that user after it.
const runConfined = async (params: {
  check: ListedCheck;
  commandName: ConfinedCommandName;
  timeout: ChildProcessTimeout;
}): Promise<ConfinedRun> =>
{
  const { run } = params.check;
  const logStderrLine = (line: string): void =>
  {
    run.log(stderrEvents[params.commandName], { line: line });
  };
  const command = await runAsCheckerUser({
    user: run.checkerUser,
    pathVariable: run.pathVariable,
    command: [
      ...run.programCommand,
      params.commandName,
      buildCheckerHomePaths(run.checkerUser.home).jobFilePath,
    ],
    timeout: params.timeout,
    onStderrLine: logStderrLine,
  });
  // The command has ended, but a process below it may live on.
  const processesEnd = await run.endCheckerProcesses(logStderrLine);

  return { ...command, processesEnd: processesEnd };
};

type EntriesPlanning = Result<ArtifactEntryPlan[], ConfinedRunFault>;

const noTimePlanning = { success: false as const, error: { kind: 'timed-out' as const, reason: NO_ENTRY_TIME_REASON } };

// Of every package of the check, that under check last. The plans stand before the prover process starts, so nothing that
// process writes reaches a key.
const planEntries = async (params: {
  check: ListedCheck;
  versions: CheckedVersion[];
  // null where the hard stop leaves the list no time.
  timeout: ChildProcessTimeout | null;
}): Promise<EntriesPlanning> =>
{
  const { check, timeout } = params;

  if (timeout === null)
  {
    return noTimePlanning;
  }

  const line = readCrateListLine(
    await runConfined({ check: check, commandName: 'list-crates', timeout: timeout }),
  );

  if (!line.success && line.error.kind === 'processes-live-on')
  {
    return line;
  }

  // Whatever the end of the list was, so the proof has the room on the disk that the unpacked packages took.
  const folders = await attemptEntry(() => createCheckerFoldersAnew(check.run.checkerUser));

  if (!folders.success)
  {
    return {
      success: false,
      error: {
        kind: 'failed',
        reason: line.success ? folders.error : `${line.error.reason}, and ${folders.error}`,
      },
    };
  }

  if (!line.success)
  {
    return line;
  }

  const plans = await attemptEntry(() =>
  {
    const crateList = parseCrateList(line.value);

    return crateList.success
      ? planCheckEntries({
        crateList: crateList.value,
        versions: params.versions,
        rootName: check.run.environment.name,
        compiler: check.toolchain.compiler,
        provenance: check.provenance,
      })
      : crateList;
  });

  return plans.success ? plans : { success: false, error: { kind: 'failed', reason: plans.error } };
};

const pickLastPlan = (planning: EntriesPlanning): EntryPlanning =>
{
  if (!planning.success)
  {
    return planning;
  }

  const lastPlan = planning.value.at(-1);

  if (lastPlan === undefined)
  {
    throw new Error('The plans of a check hold none of the version under check.');
  }

  return { success: true, value: lastPlan };
};

type CheckPlans = {
  // null for a check that needs no plan.
  planning: EntriesPlanning | null;
  // null for a check that is not asked to save its entry, also where it made the plans for the handed ones.
  ownEntryPlanning: EntryPlanning | null;
};

const planCheck = async (params: {
  check: ListedCheck;
  versions: CheckedVersion[];
  hasHandedEntries: boolean;
}): Promise<CheckPlans> =>
{
  const { check, hasHandedEntries } = params;
  const { savesArtifacts } = check.run.environment;

  if (!savesArtifacts && !hasHandedEntries)
  {
    return { planning: null, ownEntryPlanning: null };
  }

  const distance = getHardStopDistance(check);
  const ownTimeout = savesArtifacts ? getOwnCrateListTimeout(distance) : null;
  const handedTimeout = hasHandedEntries ? getHandedCrateListTimeout(distance) : null;
  const planning = await measureStep(check.run, 'crates', () =>
  {
    return planEntries({ check: check, versions: params.versions, timeout: ownTimeout ?? handedTimeout });
  });

  if (!savesArtifacts)
  {
    return { planning: planning, ownEntryPlanning: null };
  }

  // A list made for the handed entries gives the own one no time back.
  return { planning: planning, ownEntryPlanning: ownTimeout === null ? noTimePlanning : pickLastPlan(planning) };
};

const runProver = async (check: ListedCheck): Promise<ProverReport> =>
{
  const timeout = getProverTimeout(getHardStopDistance(check));

  return timeout === null
    ? buildAnswerReport(buildTimedOutAnswer(check.run.environment.timeoutSeconds))
    : decideProverReport(
      await runConfined({ check: check, commandName: 'prove', timeout: timeout }),
      check.run.environment.timeoutSeconds,
    );
};

export type CheckProof = {
  report: ProverReport;
  // null for a check that is not asked to save its entry, and for one that ended before its proof.
  ownEntryPlanning: EntryPlanning | null;
};

const buildUnprovedCheck = (reason: string): CheckProof =>
{
  return { report: buildNoVerdictReport(reason), ownEntryPlanning: null };
};

const proveCheck = async (check: ListedCheck): Promise<CheckProof> =>
{
  const assignment = await loadCheckAssignment(check);

  if (!assignment.success)
  {
    return buildUnprovedCheck(assignment.error);
  }

  const versions = await loadCheckedVersions(check, assignment.value);

  if (!versions.success)
  {
    return buildUnprovedCheck(versions.error);
  }

  const toolchainFolderPath = await measureStep(check.run, 'toolchain', () =>
  {
    return prepareToolchainFolder({
      toolchain: check.toolchain,
      toolchainsFolderPath: check.run.toolchainsFolderPath,
      loadArchive: (archive) =>
      {
        return check.run.storage.loadRegistryObject(buildCompilerArchiveKey(archive), check.signal);
      },
    });
  });

  if (!toolchainFolderPath.success)
  {
    return buildUnprovedCheck(toolchainFolderPath.error);
  }

  const job = await measureStep(check.run, 'tarballs', () =>
  {
    return prepareProverInput({
      check: check,
      versions: versions.value,
      toolchainFolderPath: toolchainFolderPath.value,
    });
  });

  if (!job.success)
  {
    return buildUnprovedCheck(job.error);
  }

  const entries = await listTakeableEntries({
    check: check,
    assignment: assignment.value,
    toolchainFolderPath: toolchainFolderPath.value,
  });
  const { planning, ownEntryPlanning } = await planCheck({
    check: check,
    versions: versions.value,
    hasHandedEntries: entries.length > 0,
  });

  // A process that lives on could take the prover process over, since both have one uid.
  if (planning !== null && !planning.success && planning.error.kind === 'processes-live-on')
  {
    return buildUnprovedCheck(planning.error.reason);
  }

  const takenEntries = await takeHandedEntries({
    check: check,
    entries: entries,
    plansBelow: planning !== null && planning.success ? planning.value.slice(0, -1) : null,
  });

  if (takenEntries.length > 0)
  {
    const replaced = await replaceProverJob(check, {
      ...job.value,
      builtCrates: takenEntries.flatMap((taken) => taken.builtCrates),
    });

    if (!replaced.success)
    {
      return buildUnprovedCheck(replaced.error);
    }
  }

  const report = await measureStep(check.run, 'proof', () => runProver(check));

  return {
    report: decideTakenReport({ check: check, takenEntries: takenEntries, report: report }),
    ownEntryPlanning: ownEntryPlanning,
  };
};

// The answer of a check, which the saves after it take as it stands.
export const decideCheck = async (check: ListedCheck): Promise<CheckProof> =>
{
  const proof = await proveCheck(check);
  const { answer } = proof.report;

  if (answer.state !== 'undecided' || answer.cause.kind !== 'no-verdict')
  {
    return proof;
  }

  check.run.log('check-undecided', { reason: answer.cause.message });

  // A load the hard stop aborted fails with a cause of its own.
  return check.signal.aborted
    ? { ...proof, report: buildAnswerReport(buildTimedOutAnswer(check.run.environment.timeoutSeconds)) }
    : proof;
};
