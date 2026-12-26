import type { CheckAnswer, CheckProvenance } from '@rattlebell/contract/checks';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { CrateAnswer } from '@rattlebell/proof-system/proof-system';

import type { Command, ReportCommandEvent } from '../command.ts';

import { mkdtemp } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { CHILD_PROCESS_TIMEOUT_MAX_SECONDS, parseTimeoutSeconds } from '@rattlebell/child-process/child-process';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import { buildInvalidArgumentsError } from '../command.ts';
import { attemptFileSystemCall, createProjectFolder, deleteFolderTree } from '../lib/file-system.ts';
import { formatCount } from '../lib/format-count.ts';
import { formatCheckAnswer } from '../resolve/answer-text.ts';
import { compilerCommands } from '../toolchain/host.ts';
import { openProofRun } from '../toolchain/project-run.ts';

export type CheckResult = {
  compiler: CompilerIdentity;
  provenance: CheckProvenance;
  // One per package of the project, each after the packages it depends on, the project itself last.
  packages: CrateAnswer[];
};

const COMMAND_TEXT = 'bell check';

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
  const deleted = await attemptFileSystemCall({
    action: 'remove the work folder',
    path: workFolderPath,
    call: () => deleteFolderTree(workFolderPath),
  });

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
  const workFolderPrefix = `${join(params.projectFolderPath, compilerCommands[COMMAND_TEXT].outputFolderPath)}-`;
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

const countAnswers = (packages: CrateAnswer[], state: CheckAnswer['state']): number =>
{
  return packages.filter((crate) => crate.answer.state === state).length;
};

const formatCountLine = (packages: CrateAnswer[]): string =>
{
  const countTexts = (['accepted', 'refused', 'undecided', 'uncheckable'] as const).map((state) =>
  {
    return `${countAnswers(packages, state)} ${state}`;
  });

  return `${formatCount(packages.length, 'package', 'packages')}: ${countTexts.join(', ')}.`;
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
  text: (result) =>
  {
    const lines = result.packages.map((crate) =>
    {
      return `${formatPackageVersionDisplayName(crate.name, crate.version)}: ${formatCheckAnswer(crate.answer)}`;
    });

    return [...lines, formatCountLine(result.packages)].join('\n');
  },
  exitStatus: (result) =>
  {
    if (countAnswers(result.packages, 'refused') > 0)
    {
      return 2;
    }

    return countAnswers(result.packages, 'accepted') === result.packages.length ? 0 : 3;
  },
};
