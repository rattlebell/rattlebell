import type { CheckProvenance } from '@rattlebell/contract/checks';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { CrateAnswer } from '@rattlebell/proof-system/proof-system';

import type { Command } from '../command.ts';

import { join } from 'node:path';

import { CHILD_PROCESS_TIMEOUT_MAX_SECONDS, parseTimeoutSeconds } from '@rattlebell/child-process/child-process';
import { commandCatalogue } from '@rattlebell/contract/commands';

import { buildInvalidArgumentsError } from '../command.ts';
import { createProjectFolder } from '../lib/file-system.ts';
import { formatCount } from '../lib/format-count.ts';
import { runInNewWorkFolder } from '../lib/work-folder.ts';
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

const WORK_FOLDER_PARENT_NAME = '.rattlebell';

const WORK_FOLDER_PREFIX = 'check-';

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

    const parentFolderPath = join(project.folderPath, WORK_FOLDER_PARENT_NAME);
    const parentFolder = await createProjectFolder({
      projectFolderPath: project.folderPath,
      folderPath: parentFolderPath,
    });

    if (!parentFolder.success)
    {
      return parentFolder;
    }

    const outcome = await runInNewWorkFolder({
      parentFolderPath: parentFolderPath,
      prefix: WORK_FOLDER_PREFIX,
      reportLeftover: (error) =>
      {
        context.report({ kind: 'notice', text: error.message });
      },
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
