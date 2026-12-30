import type { CheckProvenance } from '@rattlebell/contract/checks';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { CrateAnswer, TruncatedErrors } from '@rattlebell/proof-system/proof-system';

import type { Command } from '../command.ts';

import { CHILD_PROCESS_TIMEOUT_MAX_SECONDS } from '@rattlebell/child-process/child-process';

import { formatCount } from '../lib/format-count.ts';
import { reportIgnoredLogic } from '../lib/ignored-logic.ts';
import { rememberProof } from '../lib/known-proof.ts';
import { parsePositiveIntegerOption } from '../lib/positive-integer-option.ts';
import { runInStoreWorkFolder } from '../lib/work-folder.ts';
import { buildNext, buildNote, parseAsideProse } from '../output/blocks.ts';
import { getFindingsExitStatus } from '../output/finding-blocks.ts';
import {
  buildProvedBlock,
  buildUnprovedBlock,
  listCheckedPackageBlocks,
  listPackageRowStates,
} from '../output/proof-report.ts';
import { countUnprovedGoals } from '../resolve/answer-text.ts';
import { isEveryPackageAccepted } from '../resolve/package-answers.ts';
import { openProofRun } from '../toolchain/project-run.ts';
import { listProofAnnotations } from './proof-annotations.ts';

export type CheckResult = {
  compiler: CompilerIdentity;
  provenance: CheckProvenance;
  // Absolute. In the last package alone the places are relative to this folder.
  projectFolder: string;
  truncatedErrors?: TruncatedErrors;
  // One per package of the project, each after the packages it depends on, the project itself last.
  packages: CrateAnswer[];
};

const COMMAND_TEXT = 'bell check';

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

    await reportIgnoredLogic({ project: run.project, report: context.report, reportedLinks: [] });

    context.report({
      kind: 'activity',
      label: `Proving ${formatCount(run.project.crates.length, 'package', 'packages')}`,
      progress: null,
    });

    // In the store, as each other run of the compiler, so its files do not cross into the file system of Windows where a
    // project in WSL2 stands below /mnt/c. What a killed check of bell 0.14.0 or older left below .rattlebell/ of a
    // project stays there.
    const outcome = await runInStoreWorkFolder({
      store: context.store,
      jobName: 'check',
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

    const { truncatedErrors } = outcome.value;

    return {
      success: true,
      value: {
        projectFolder: project.folderPath,
        compiler: run.toolchain.compiler,
        provenance: {
          ...run.toolchain.integrities,
          proofSystem: proofSystem.identity,
          bellVersion: context.bellVersion,
        },
        packages: outcome.value.crates,
        ...(truncatedErrors === undefined ? {} : { truncatedErrors: truncatedErrors }),
      },
    };
  },
  blocks: (result, reader) =>
  {
    const { packages } = result;
    const summary = isEveryPackageAccepted(packages)
      ? buildProvedBlock({ packages: packages, state: 'verdict', title: 'Every contract holds' })
      : buildUnprovedBlock(packages, [], result.truncatedErrors);

    const hasOpenGoal = packages.some((crate) => countUnprovedGoals(crate.answer) > 0);

    return [
      summary,
      ...listCheckedPackageBlocks(packages, reader),
      buildNote(parseAsideProse('`bell check` runs no test, `bell test` does')),
      // Drawn for a person alone.
      ...(hasOpenGoal ? [buildNext({ command: 'prove', text: 'work on the open goals' })] : []),
    ];
  },
  annotations: listProofAnnotations,
  exitStatus: (result) =>
  {
    return getFindingsExitStatus(listPackageRowStates(result.packages));
  },
};
