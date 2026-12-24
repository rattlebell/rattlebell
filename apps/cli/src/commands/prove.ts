import type { ChildProcessEnd, ChildProcessTimeout } from '@rattlebell/child-process/child-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { Command, CommandContext, ReportCommandEvent } from '../command.ts';
import type { BazelWorkspace } from '../lib/bazel-workspace.ts';
import type { ProveResult } from '../resolve/trial-outcome.ts';
import type { TrialPlan } from '../resolve/trial-plan.ts';
import type { Bazel } from '../toolchain/bazel/bazel.ts';

import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { formatChildProcessOutcome } from '@rattlebell/child-process/child-process';

import { findBazelFault, openBazelWorkspace, runWithDownloadFallback } from '../lib/bazel-workspace.ts';
import { loadInstalledCrates } from '../lib/crate-manifests.ts';
import {
  attemptFileSystemCall,
  createFileWhole,
  createFolder,
  loadFileTextIfPresent,
  replaceFileWhole,
} from '../lib/file-system.ts';
import { formatCount } from '../lib/format-count.ts';
import { isInterrupted } from '../resolve/bazel-end.ts';
import { getProveExitStatus, isDefaultTacticAdvised, readTrial } from '../resolve/trial-outcome.ts';
import { buildTrialCommand, formatPreparationKey, planTrial } from '../resolve/trial-plan.ts';

const COMMAND_TEXT = 'bell prove';

const PROOFS_ROOT_PATH = 'proofs/Lib.antt';

const DEFAULT_TACTIC_PROOFS_TEXT = `from RattleGenerated.Prelude use ThisTarget
mod proofs ⦃this_target : ThisTarget⦄ where

pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic
`;

const createDefaultTacticProofs = async (
  projectFolderPath: string,
  report: ReportCommandEvent,
): Promise<BellResult<null>> =>
{
  const filePath = join(projectFolderPath, PROOFS_ROOT_PATH);
  const folder = await createFolder({ folderPath: dirname(filePath) });

  if (!folder.success)
  {
    return folder;
  }

  const file = await createFileWhole({ filePath: filePath, content: DEFAULT_TACTIC_PROOFS_TEXT });

  if (!file.success)
  {
    return file;
  }

  switch (file.value)
  {
    case 'created':
      report({ kind: 'notice', text: `Wrote ${PROOFS_ROOT_PATH}, whose default tactic tries every goal.` });
      break;
    case 'exists':
      report({ kind: 'notice', text: `${PROOFS_ROOT_PATH} exists, so --default-tactic leaves it as it is.` });
      break;
  }

  return { success: true, value: null };
};

// A line of Bazel or of the trial, shown only once the run it belongs to gives no answer.
type HeldLine = {
  stream: 'stdout' | 'stderr';
  line: string;
};

const runHoldingLines = (params: {
  bazel: Bazel;
  command: string[];
  timeout: ChildProcessTimeout | null;
  // Gains each line of the run.
  heldLines: HeldLine[];
}): Promise<BellResult<ChildProcessEnd>> =>
{
  return params.bazel.run({
    command: params.command,
    timeout: params.timeout,
    onLine: (stream, line) =>
    {
      params.heldLines.push({ stream: stream, line: line });
    },
  });
};

const reportHeldLines = (heldLines: HeldLine[], report: ReportCommandEvent): void =>
{
  for (const heldLine of heldLines)
  {
    report({ kind: 'compiler-output', stream: heldLine.stream, line: heldLine.line });
  }
};

const isPreparationKept = async (trial: TrialPlan, key: string | null): Promise<BellResult<boolean>> =>
{
  if (key === null)
  {
    return { success: true, value: false };
  }

  const keptKey = await loadFileTextIfPresent(trial.keyPath);

  return keptKey.success ? { success: true, value: keptKey.value === key } : keptKey;
};

// The key goes first, so none outlives its script.
const deletePreparation = async (trial: TrialPlan): Promise<BellError | null> =>
{
  for (const path of [trial.keyPath, trial.scriptPath])
  {
    const deleted = await attemptFileSystemCall({
      action: 'delete',
      path: path,
      call: () => rm(path, { force: true }),
    });

    if (!deleted.success)
    {
      return deleted.error;
    }
  }

  return null;
};

type TrialRound = {
  workspace: BazelWorkspace;
  trial: TrialPlan;
  // Null when no preparation is kept.
  key: string | null;
  only: string | null;
  context: CommandContext;
};

const findPreparationRunFault = async (round: TrialRound, heldLines: HeldLine[]): Promise<BellError | null> =>
{
  const { workspace, context } = round;
  const runs = await runWithDownloadFallback<ChildProcessEnd>({
    workspace: workspace,
    commands: round.trial.bazelCommands,
    timeout: null,
    now: context.now,
    run: (command, timeout) =>
    {
      return runHoldingLines({ bazel: workspace.bazel, command: command, timeout: timeout, heldLines: heldLines });
    },
    findOpenEnd: (end) =>
    {
      return end.kind === 'exited' && end.exitCode === 0 ? null : end;
    },
    reportFallback: (end) =>
    {
      context.report({
        kind: 'notice',
        text: `Bazel ${
          formatChildProcessOutcome(end)
        } before the trial was prepared, so ${COMMAND_TEXT} prepares once more without sparing downloads.`,
      });
    },
  });

  if (!runs.success)
  {
    return runs.error;
  }

  const answered = runs.value.plain ?? { success: true, value: runs.value.sparing };

  if (!answered.success)
  {
    return answered.error;
  }

  const end = answered.value;

  if (end.kind === 'exited' && end.exitCode === 0)
  {
    return null;
  }

  return workspace.bazel.findHostFault({ end: end, failedActionExitCodes: [] }) ?? {
    code: 'build-failed',
    message: `Bazel ${formatChildProcessOutcome(end)} before the trial was prepared.`,
    fix:
      `If you stopped it, run \`${COMMAND_TEXT}\` again. Otherwise read the output of Bazel that ${COMMAND_TEXT} reported before this error and fix the cause it names, such as a dependency whose proofs fail, then run \`${COMMAND_TEXT}\` again.`,
  };
};

// Builds what the trial needs and writes its script, then the key that says so.
const prepareTrial = async (round: TrialRound): Promise<BellError | null> =>
{
  const deleteFault = await deletePreparation(round.trial);

  if (deleteFault !== null)
  {
    return deleteFault;
  }

  const bazelFault = await findBazelFault(round.workspace, null);

  if (bazelFault !== null)
  {
    return bazelFault;
  }

  round.context.report({ kind: 'activity', label: 'Preparing the trial with Bazel', progress: null });

  const heldLines: HeldLine[] = [];
  const runFault = await findPreparationRunFault(round, heldLines);

  if (runFault !== null)
  {
    reportHeldLines(heldLines, round.context.report);

    return runFault;
  }

  if (round.key === null)
  {
    return null;
  }

  const saved = await replaceFileWhole({ filePath: round.trial.keyPath, content: round.key });

  return saved.success ? null : saved.error;
};

type TrialRunAnswered = {
  isAnswered: true;
  result: ProveResult;
};

type TrialRunUnanswered = {
  isAnswered: false;
  hasBeenInterrupted: boolean;
  heldLines: HeldLine[];
  error: BellError;
};

type TrialRun = TrialRunAnswered | TrialRunUnanswered;

const runTrial = async (round: TrialRound): Promise<TrialRun> =>
{
  const { bazel } = round.workspace;
  const heldLines: HeldLine[] = [];

  round.context.report({ kind: 'activity', label: 'Trying the goals of the project', progress: null });

  const end = await runHoldingLines({
    bazel: bazel,
    command: buildTrialCommand(round.trial, round.only),
    timeout: null,
    heldLines: heldLines,
  });

  if (!end.success)
  {
    return { isAnswered: false, hasBeenInterrupted: false, heldLines: heldLines, error: end.error };
  }

  const errorLines = heldLines.filter((heldLine) => heldLine.stream === 'stderr').map((heldLine) => heldLine.line);
  const result = readTrial({
    text: errorLines.join('\n'),
    end: end.value,
    bazelPackage: round.trial.bazelPackage,
  });

  if (result !== null)
  {
    return { isAnswered: true, result: result };
  }

  const hostFault = bazel.findHostFault({ end: end.value, failedActionExitCodes: [] });

  return {
    isAnswered: false,
    hasBeenInterrupted: isInterrupted(end.value),
    heldLines: heldLines,
    error: hostFault ?? {
      code: 'build-failed',
      message: `The trial ${formatChildProcessOutcome(end.value)} without an answer of Rattle.`,
      fix:
        `If you stopped it, run \`${COMMAND_TEXT}\` again. Otherwise read the output that ${COMMAND_TEXT} reported before this error, fix the cause it names, then run \`${COMMAND_TEXT}\` again.`,
    },
  };
};

const finishTrial = (run: TrialRun, report: ReportCommandEvent): BellResult<ProveResult> =>
{
  if (run.isAnswered)
  {
    return { success: true, value: run.result };
  }

  reportHeldLines(run.heldLines, report);

  return { success: false, error: run.error };
};

// A kept preparation whose trial gives no answer may be damaged, such as by a removed output of Bazel, so the trial is
// prepared anew once.
const proveRound = async (round: TrialRound): Promise<BellResult<ProveResult>> =>
{
  const { report } = round.context;
  const kept = await isPreparationKept(round.trial, round.key);

  if (!kept.success)
  {
    return kept;
  }

  if (kept.value)
  {
    const keptRun = await runTrial(round);

    if (keptRun.isAnswered || keptRun.hasBeenInterrupted)
    {
      return finishTrial(keptRun, report);
    }

    report({
      kind: 'notice',
      text: `The kept preparation gave no answer of Rattle, so ${COMMAND_TEXT} prepares the trial anew.`,
    });
  }

  const preparationFault = await prepareTrial(round);

  if (preparationFault !== null)
  {
    return { success: false, error: preparationFault };
  }

  return finishTrial(await runTrial(round), report);
};

const formatCountLine = (result: ProveResult): string =>
{
  const holeCount = result.goals.filter((goal) => goal.kind === 'hole').length;
  const goalCount = result.goals.length - holeCount;
  const counts: string[] = [];

  if (goalCount > 0)
  {
    counts.push(formatCount(goalCount, 'open goal', 'open goals'));
  }

  if (holeCount > 0)
  {
    counts.push(formatCount(holeCount, 'hole', 'holes'));
  }

  if (result.mistakes.length > 0)
  {
    counts.push(formatCount(result.mistakes.length, 'mistake', 'mistakes'));
  }

  if (result.unprintedErrorCount > 0)
  {
    counts.push(`${formatCount(result.unprintedErrorCount, 'more error', 'more errors')} that Rattle did not print`);
  }

  return counts.length === 0 ? 'No goal open.' : `${counts.join(', ')}.`;
};

export const proveCommand: Command<'prove', ProveResult> = {
  run: async (input, context) =>
  {
    const installed = await loadInstalledCrates(context.cwd, COMMAND_TEXT);

    if (!installed.success)
    {
      return installed;
    }

    if (input.options['default-tactic'])
    {
      const proofs = await createDefaultTacticProofs(installed.value.project.folderPath, context.report);

      if (!proofs.success)
      {
        return proofs;
      }
    }

    const workspace = await openBazelWorkspace({
      installed: installed.value,
      commandText: COMMAND_TEXT,
      timeout: null,
      context: context,
    });

    if (!workspace.success)
    {
      return workspace;
    }

    const { plan, integrities, ownSourcePaths } = workspace.value;
    const trial = planTrial(plan);
    const key = formatPreparationKey({
      workspace: plan,
      trial: trial,
      lockfile: installed.value.lockfile,
      integrities: integrities,
      ownSourcePaths: ownSourcePaths,
    });
    const proved = await proveRound({
      workspace: workspace.value,
      trial: trial,
      key: key,
      only: input.options.only,
      context: context,
    });

    if (proved.success && isDefaultTacticAdvised(proved.value) && !ownSourcePaths.includes(PROOFS_ROOT_PATH))
    {
      context.report({
        kind: 'notice',
        text:
          `The project has no ${PROOFS_ROOT_PATH}. Run \`${COMMAND_TEXT} --default-tactic\` to write it with the line Rattle advises, so that a tactic tries every goal.`,
      });
    }

    return proved;
  },
  text: (result) =>
  {
    const summary = `${formatCountLine(result)}\nOnly \`bell check\` gives the verdict.`;

    return [...result.reports, summary].join('\n\n');
  },
  exitStatus: getProveExitStatus,
};
