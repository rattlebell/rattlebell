import type { CheckProvenance } from '@rattlebell/contract/checks';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { CrateAnswer } from '@rattlebell/proof-system/proof-system';

import type { Command, ReportCommandEvent } from '../command.ts';

import { mkdtemp } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { CHILD_PROCESS_TIMEOUT_MAX_SECONDS, parseTimeoutSeconds } from '@rattlebell/child-process/child-process';
import { commandCatalogue } from '@rattlebell/contract/commands';

import { buildInvalidArgumentsError } from '../command.ts';
import { attemptFileSystemCall, createProjectFolder, deleteFolder } from '../lib/file-system.ts';
import { formatCount } from '../lib/format-count.ts';
import { buildNext } from '../output/blocks.ts';
import {
  buildProvedBlock,
  buildUnprovedBlock,
  countAnswers,
  isEveryPackageAccepted,
  listPackageLines,
  listPersonPackageBlocks,
} from '../output/proof-report.ts';
import { countUnprovedGoals, describeCheckAnswer } from '../resolve/answer-text.ts';
import { openProofRun } from '../toolchain/project-run.ts';

export type CheckResult = {
  compiler: CompilerIdentity;
  provenance: CheckProvenance;
  // One per package of the project, each after the packages it depends on, the project itself last.
  packages: CrateAnswer[];
};

const COMMAND_TEXT = 'bell check';

const WORK_FOLDER_PREFIX = '.rattlebell/check-';

const parseTimeoutOption = (timeoutText: string | null): BellResult<number | null> =>
{
  if (timeoutText === null)
  {
    return { success: true, value: null };
  }

  const seconds = parseTimeoutSeconds(timeoutText);

  if (seconds === null)
  {
    return {
      success: false,
      error: buildInvalidArgumentsError(
        { name: 'check', description: commandCatalogue.check },
        `--timeout takes a whole number of seconds from 1 to ${CHILD_PROCESS_TIMEOUT_MAX_SECONDS}, but got: ${timeoutText}.`,
      ),
    };
  }

  return { success: true, value: seconds };
};

// The answers stand whether the folder goes or not, so a removal that fails is a notice.
const deleteWorkFolder = async (workFolderPath: string, report: ReportCommandEvent): Promise<void> =>
{
  const deleted = await deleteFolder(workFolderPath);

  if (!deleted.success)
  {
    report({ kind: 'notice', text: deleted.error.message });
  }
};

// Runs in a folder nothing wrote to before, so nothing an earlier run left can change an answer, and removes it after
// every end of the run this process sees.
const runInNewWorkFolder = async <T>(params: {
  projectFolderPath: string;
  report: ReportCommandEvent;
  run: (workFolderPath: string) => Promise<BellResult<T>>;
}): Promise<BellResult<T>> =>
{
  const workFolderPrefix = join(params.projectFolderPath, WORK_FOLDER_PREFIX);
  const parentFolderPath = dirname(workFolderPrefix);
  const parentFolder = await createProjectFolder({
    projectFolderPath: params.projectFolderPath,
    folderPath: parentFolderPath,
  });

  if (!parentFolder.success)
  {
    return parentFolder;
  }

  const workFolderPath = await attemptFileSystemCall({
    action: 'create a work folder in',
    path: parentFolderPath,
    call: () => mkdtemp(workFolderPrefix),
  });

  if (!workFolderPath.success)
  {
    return workFolderPath;
  }

  try
  {
    return await params.run(workFolderPath.value);
  }
  finally
  {
    await deleteWorkFolder(workFolderPath.value, params.report);
  }
};

export const checkCommand: Command<'check', CheckResult> = {
  run: async (input, context) =>
  {
    const timeoutSeconds = parseTimeoutOption(input.options.timeout);

    if (!timeoutSeconds.success)
    {
      return timeoutSeconds;
    }

    const opened = await openProofRun({ context: context, commandText: COMMAND_TEXT });

    if (!opened.success)
    {
      return opened;
    }

    const { project, proofSystem, run } = opened.value;

    context.report({
      kind: 'activity',
      label: `Proving ${formatCount(run.project.crates.length, 'package', 'packages')}`,
      progress: null,
    });

    const outcome = await runInNewWorkFolder({
      projectFolderPath: project.folderPath,
      report: context.report,
      run: (workFolderPath) =>
      {
        return proofSystem.proveProject({
          ...run,
          workFolderPath: workFolderPath,
          timeoutSeconds: timeoutSeconds.value,
        });
      },
    });

    if (!outcome.success)
    {
      return outcome;
    }

    return {
      success: true,
      value: {
        compiler: run.toolchain.compiler,
        provenance: {
          ...run.toolchain.integrities,
          proofSystem: proofSystem.identity,
          bellVersion: context.bellVersion,
        },
        packages: outcome.value.crates,
      },
    };
  },
  blocks: (result, reader) =>
  {
    const { packages } = result;
    const summary = isEveryPackageAccepted(packages)
      ? buildProvedBlock({ packages: packages, state: 'verdict', title: 'Every contract holds' })
      : buildUnprovedBlock(packages, []);

    if (reader.form === 'plain')
    {
      return [summary, ...listPackageLines(packages, describeCheckAnswer)];
    }

    const hasOpenGoal = packages.some((crate) => countUnprovedGoals(crate.answer) > 0);

    return [
      summary,
      ...listPersonPackageBlocks({
        packages: packages,
        describeAnswer: describeCheckAnswer,
        isVerbose: reader.isVerbose,
      }),
      ...(hasOpenGoal ? [buildNext({ command: 'prove', text: 'work on the open goals' })] : []),
    ];
  },
  exitStatus: (result) =>
  {
    if (countAnswers(result.packages, 'refused') > 0)
    {
      return 2;
    }

    return isEveryPackageAccepted(result.packages) ? 0 : 3;
  },
};
