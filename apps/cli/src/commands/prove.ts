import type { ChildProcessEnd } from '@rattlebell/child-process/child-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { Command, CommandContext, CommandEventCompilerOutput, ReportCommandEvent } from '../command.ts';
import type { ProveResult } from '../resolve/trial-outcome.ts';
import type { TrialPlan } from '../resolve/trial-plan.ts';
import type { Bazel } from '../toolchain/bazel/bazel.ts';
import type { BazelWorkspace } from '../toolchain/bazel/workspace.ts';

import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';

import { formatChildProcessOutcome, hasSucceeded } from '@rattlebell/child-process/child-process';

import { loadInstalledCrates } from '../lib/crate-manifests.ts';
import { findLinkedSourcePath } from '../lib/crate-sources.ts';
import {
  createFileWhole,
  createFolder,
  deleteFiles,
  loadFileBytesIfPresent,
  loadFileTextIfPresent,
  replaceFileWhole,
} from '../lib/file-system.ts';
import { formatCount } from '../lib/format-count.ts';
import { isInterrupted } from '../resolve/bazel/end.ts';
import { getProveExitStatus, isDefaultTacticAdvised, readTrial } from '../resolve/trial-outcome.ts';
import {
  buildTrialArguments,
  formatPreparationKey,
  formatPreparationRecord,
  planTrial,
} from '../resolve/trial-plan.ts';
import { findBazelFault, openBazelWorkspace, runWithDownloadFallback } from '../toolchain/bazel/workspace.ts';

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

const reportLines = (lines: CommandEventCompilerOutput[], report: ReportCommandEvent): void =>
{
  for (const line of lines)
  {
    report(line);
  }
};

const formatRecord = (key: string, scriptBytes: Uint8Array): string =>
{
  return formatPreparationRecord(key, createHash('sha256').update(scriptBytes).digest('hex'));
};

// Kept only while the record of the user names this key and the bytes the script has now.
const isPreparationKept = async (params: {
  trial: TrialPlan;
  recordPath: string;
  key: string | null;
}): Promise<BellResult<boolean>> =>
{
  const { trial, recordPath, key } = params;

  if (key === null)
  {
    return { success: true, value: false };
  }

  const keptRecord = await loadFileTextIfPresent(recordPath);

  if (!keptRecord.success || keptRecord.value === null)
  {
    return keptRecord.success ? { success: true, value: false } : keptRecord;
  }

  const scriptBytes = await loadFileBytesIfPresent(trial.scriptPath);

  if (!scriptBytes.success || scriptBytes.value === null)
  {
    return scriptBytes.success ? { success: true, value: false } : scriptBytes;
  }

  return { success: true, value: keptRecord.value === formatRecord(key, scriptBytes.value) };
};

type TrialRound = {
  workspace: BazelWorkspace;
  trial: TrialPlan;
  // Holds the record of the preparation that wrote the script, in the folder of rattlebell of the user.
  recordPath: string;
  // Null when no preparation is kept.
  key: string | null;
  only: string | null;
  context: CommandContext;
};

const findBazelEndError = (bazel: Bazel, end: BellResult<ChildProcessEnd>): BellError | null =>
{
  if (!end.success)
  {
    return end.error;
  }

  if (hasSucceeded(end.value))
  {
    return null;
  }

  return bazel.findHostFault({ end: end.value, failedActionExitCodes: [] }) ?? {
    code: 'build-failed',
    message: `Bazel ${formatChildProcessOutcome(end.value)} before the trial was prepared.`,
    fix:
      `If you stopped it, run \`${COMMAND_TEXT}\` again. Otherwise read the output of Bazel that ${COMMAND_TEXT} reported before this error and fix the cause it names, such as a dependency whose proofs fail, then run \`${COMMAND_TEXT}\` again.`,
  };
};

// Reports the lines of Bazel only with a fault.
const findPreparationRunFault = async (round: TrialRound): Promise<BellError | null> =>
{
  // Of every run of Bazel, in their order: without a network, the sparing run alone may name the cause.
  const lines: CommandEventCompilerOutput[] = [];
  const runs = await runWithDownloadFallback<ChildProcessEnd>({
    workspace: round.workspace,
    commands: round.trial.bazelCommands,
    timeout: null,
    context: round.context,
    run: (command, timeout) =>
    {
      return round.workspace.bazel.run({
        command: command,
        timeout: timeout,
        onLine: (stream, line) =>
        {
          lines.push({ kind: 'compiler-output', stream: stream, line: line });
        },
      });
    },
    findOpenEnd: (end) =>
    {
      return hasSucceeded(end) ? null : end;
    },
    fallbackText: `the trial was prepared, so ${COMMAND_TEXT} prepares`,
  });
  const lastEnd = runs.success ? runs.value.plain ?? { success: true, value: runs.value.sparing } : runs;
  const error = findBazelEndError(round.workspace.bazel, lastEnd);

  if (error !== null)
  {
    reportLines(lines, round.context.report);
  }

  return error;
};

// Builds what the trial needs and writes its script, then the record that says so.
const prepareTrial = async (round: TrialRound): Promise<BellError | null> =>
{
  // The record goes first, so none outlives its script.
  const deleted = await deleteFiles([round.recordPath, round.trial.scriptPath]);

  if (!deleted.success)
  {
    return deleted.error;
  }

  const bazelFault = await findBazelFault(round.workspace, null);

  if (bazelFault !== null)
  {
    return bazelFault;
  }

  round.context.report({ kind: 'activity', label: 'Preparing the trial with Bazel', progress: null });

  const runFault = await findPreparationRunFault(round);

  if (runFault !== null)
  {
    return runFault;
  }

  if (round.key === null)
  {
    return null;
  }

  const scriptBytes = await loadFileBytesIfPresent(round.trial.scriptPath);

  if (!scriptBytes.success)
  {
    return scriptBytes.error;
  }

  // Bazel answered success and wrote no script: nothing is kept, and the trial names the missing script.
  if (scriptBytes.value === null)
  {
    return null;
  }

  const recordsFolder = await createFolder({ folderPath: dirname(round.recordPath), mode: 0o700 });

  if (!recordsFolder.success)
  {
    return recordsFolder.error;
  }

  const saved = await replaceFileWhole({
    filePath: round.recordPath,
    content: formatRecord(round.key, scriptBytes.value),
    fileMode: 0o600,
  });

  return saved.success ? null : saved.error;
};

type TrialRunAnswered = {
  isAnswered: true;
  result: ProveResult;
};

type TrialRunUnanswered = {
  isAnswered: false;
  hasBeenInterrupted: boolean;
  lines: CommandEventCompilerOutput[];
  error: BellError;
};

type TrialRun = TrialRunAnswered | TrialRunUnanswered;

const runTrial = async (round: TrialRound): Promise<TrialRun> =>
{
  round.context.report({ kind: 'activity', label: 'Trying the goals of the project', progress: null });

  const lines: CommandEventCompilerOutput[] = [];
  const end = await round.workspace.bazel.runTrial({
    scriptPath: round.trial.scriptPath,
    scriptArguments: buildTrialArguments(round.only),
    onLine: (stream, line) =>
    {
      lines.push({ kind: 'compiler-output', stream: stream, line: line });
    },
  });

  if (!end.success)
  {
    return { isAnswered: false, hasBeenInterrupted: false, lines: lines, error: end.error };
  }

  const errorLines = lines.filter((line) => line.stream === 'stderr').map((line) => line.line);
  const result = readTrial({
    text: errorLines.join('\n'),
    end: end.value,
    bazelPackage: round.trial.bazelPackage,
  });

  if (result !== null)
  {
    return { isAnswered: true, result: result };
  }

  return {
    isAnswered: false,
    hasBeenInterrupted: isInterrupted(end.value),
    lines: lines,
    error: round.workspace.bazel.findTrialHostFault(end.value) ?? {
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

  reportLines(run.lines, report);

  return { success: false, error: run.error };
};

// A kept preparation whose trial gives no answer may be damaged, such as by a removed output of Bazel, so the trial is
// prepared anew once.
const proveRound = async (round: TrialRound): Promise<BellResult<ProveResult>> =>
{
  const { report } = round.context;
  const kept = await isPreparationKept({ trial: round.trial, recordPath: round.recordPath, key: round.key });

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

    const linkedProofsPath = await findLinkedSourcePath(installed.value.project.folderPath, PROOFS_ROOT_PATH);

    if (!linkedProofsPath.success)
    {
      return linkedProofsPath;
    }

    if (linkedProofsPath.value !== null)
    {
      context.report({
        kind: 'notice',
        text:
          `${linkedProofsPath.value} is a link, and bell reads no link, so no proof it leads to counts. Put the files themselves in its place.`,
      });
    }

    if (input.options['default-tactic'] && linkedProofsPath.value === null)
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
    const outputFolderSha256Hex = createHash('sha256').update(plan.outputFolderPath).digest('hex');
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
      recordPath: join(context.preparationsFolderPath, outputFolderSha256Hex),
      key: key,
      only: input.options.only,
      context: context,
    });

    const isProofsRootMissing = linkedProofsPath.value === null && !ownSourcePaths.includes(PROOFS_ROOT_PATH);

    if (proved.success && isDefaultTacticAdvised(proved.value) && isProofsRootMissing)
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
    const summary = `${formatCountLine(result)}
Only \`bell check\` gives the verdict.`;

    return [...result.reports, summary].join('\n\n');
  },
  exitStatus: getProveExitStatus,
};
