import type { CheckProvenance } from '@rattlebell/contract/checks';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { CrateAnswer } from '@rattlebell/proof-system/proof-system';

import type { Command } from '../command.ts';

import { join } from 'node:path';

import { CHILD_PROCESS_TIMEOUT_MAX_SECONDS } from '@rattlebell/child-process/child-process';

import { createProjectFolder } from '../lib/file-system.ts';
import { formatCount } from '../lib/format-count.ts';
import { rememberProof } from '../lib/known-proof.ts';
import { parsePositiveIntegerOption } from '../lib/positive-integer-option.ts';
import { runInNewWorkFolder } from '../lib/work-folder.ts';
import { buildNext, buildNote, parseAsideProse } from '../output/blocks.ts';
import { getFindingsExitStatus } from '../output/finding-blocks.ts';
import {
  buildProvedBlock,
  buildUnprovedBlock,
  countAnswers,
  listPackageLines,
  listPackageRowStates,
  listPersonPackageBlocks,
} from '../output/proof-report.ts';
import { countUnprovedGoals, describeCheckAnswer } from '../resolve/answer-text.ts';
import { isEveryPackageAccepted } from '../resolve/package-answers.ts';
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

export const checkCommand: Command<'check', CheckResult> = {
  run: async (input, context) =>
  {
    const timeoutSeconds = parsePositiveIntegerOption({
      commandName: 'check',
      optionName: 'timeout',
      text: input.options.timeout,
      maximum: CHILD_PROCESS_TIMEOUT_MAX_SECONDS,
    });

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

    await rememberProof({
      store: context.store,
      projectFolderPath: project.folderPath,
      provedBy: COMMAND_TEXT,
      outcome: outcome.value,
      report: context.report,
    });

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

    const testNote = buildNote(parseAsideProse('`bell check` runs no test, `bell test` does'));

    if (reader.form === 'plain')
    {
      return [summary, ...listPackageLines(packages, describeCheckAnswer), testNote];
    }

    const hasOpenGoal = packages.some((crate) => countUnprovedGoals(crate.answer) > 0);

    return [
      summary,
      ...listPersonPackageBlocks({
        packages: packages,
        describeAnswer: describeCheckAnswer,
        isVerbose: reader.isVerbose,
      }),
      testNote,
      ...(hasOpenGoal ? [buildNext({ command: 'prove', text: 'work on the open goals' })] : []),
    ];
  },
  exitStatus: (result) =>
  {
    return getFindingsExitStatus(listPackageRowStates(result.packages));
  },
};
