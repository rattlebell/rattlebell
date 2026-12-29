import type { BellResult } from '@rattlebell/contract/errors';
import type { CrateAnswer, DetailedAnswer, ProofRun, TruncatedErrors } from '@rattlebell/proof-system/proof-system';

import type { Command, ReportCommandEvent } from '../command.ts';
import type { PackageStore } from '../lib/store.ts';
import type { Block, OutputReader } from '../output/blocks.ts';
import type { AnswerDescription } from '../resolve/answer-text.ts';
import type { OpenedProofRun } from '../toolchain/project-run.ts';

import { join } from 'node:path';

import { DEFAULT_TACTIC_PROOFS_TEXT, PROOFS_ROOT_PATH } from '@rattlebell/proof-system/proofs-root';

import { loadEntryStats } from '../lib/file-system.ts';
import { formatCount } from '../lib/format-count.ts';
import { reportIgnoredLogic } from '../lib/ignored-logic.ts';
import { rememberProof } from '../lib/known-proof.ts';
import { createPackageFile, findLinkedSourcePath } from '../lib/package-files.ts';
import { buildAside, buildNext, buildNote, parseAsideProse } from '../output/blocks.ts';
import {
  buildProvedBlock,
  buildUnprovedBlock,
  listPackageLines,
  listPersonPackageBlocks,
  listUnreachedBlocks,
} from '../output/proof-report.ts';
import { countOpenGoals, countUnprovedGoals, describeProofAnswer, formatTrust } from '../resolve/answer-text.ts';
import { isEveryPackageAccepted, isUnreachedPackage } from '../resolve/package-answers.ts';
import { openProofRun, runProjectCommand } from '../toolchain/project-run.ts';

export type ProveResult = {
  truncatedErrors?: TruncatedErrors;
  // One per package of the project, each after the packages it depends on, the project itself last.
  packages: CrateAnswer<DetailedAnswer>[];
};

// Answers the entry on the way to the root of the proofs that is a link, for which it writes nothing; null when none is.
const createDefaultTacticProofs = async (
  projectFolderPath: string,
  report: ReportCommandEvent,
): Promise<BellResult<string | null>> =>
{
  const file = await createPackageFile({
    packageFolderPath: projectFolderPath,
    path: PROOFS_ROOT_PATH,
    content: DEFAULT_TACTIC_PROOFS_TEXT,
  });

  if (!file.success)
  {
    return file;
  }

  switch (file.value.kind)
  {
    case 'created':
      report({ kind: 'notice', text: `Wrote ${PROOFS_ROOT_PATH}, whose default tactic tries every goal.` });

      return { success: true, value: null };
    case 'exists':
      report({ kind: 'notice', text: `${PROOFS_ROOT_PATH} exists, so --default-tactic leaves it as it is.` });

      return { success: true, value: null };
    case 'linked':
      return { success: true, value: file.value.linkedPath };
  }
};

// Reports a link in the way of the proofs, and writes their root where the option asks for it.
const prepareProofsRoot = async (params: {
  projectFolderPath: string;
  isDefaultTacticWanted: boolean;
  report: ReportCommandEvent;
}): Promise<BellResult<string | null>> =>
{
  const linkedPath = params.isDefaultTacticWanted
    ? await createDefaultTacticProofs(params.projectFolderPath, params.report)
    : await findLinkedSourcePath(params.projectFolderPath, PROOFS_ROOT_PATH);

  if (!linkedPath.success || linkedPath.value === null)
  {
    return linkedPath;
  }

  params.report({
    kind: 'notice',
    text:
      `${linkedPath.value} is a link, and bell reads no link, so no proof it leads to counts. Put the files themselves in its place.`,
  });

  return linkedPath;
};

const isProofsRootMissing = async (projectFolderPath: string): Promise<boolean> =>
{
  const stats = await loadEntryStats(join(projectFolderPath, PROOFS_ROOT_PATH));

  return stats.success && stats.value === null;
};

// The packages without a proof for another cause than an open goal, of their own or of another package.
const listStoppedPackages = (packages: CrateAnswer[]): CrateAnswer[] =>
{
  return packages.filter((crate) =>
  {
    switch (crate.answer.state)
    {
      case 'accepted':
        return false;
      case 'refused':
        return crate.answer.cause.kind === 'source-rejected';
      case 'undecided':
        return !isUnreachedPackage(crate);
      case 'uncheckable':
        return true;
    }
  });
};

const formatOpenGoals = (count: number, isTruncated: boolean): string =>
{
  if (count === 0)
  {
    return isTruncated ? 'No open goal listed' : 'No goal open';
  }

  const text = formatCount(count, 'open goal', 'open goals');

  return isTruncated ? `${text} listed` : text;
};

const formatGoalCounts = (packages: CrateAnswer[], isTruncated: boolean): string =>
{
  const stoppedCount = listStoppedPackages(packages).length;
  const goalText = formatOpenGoals(countOpenGoals(packages), isTruncated);

  return stoppedCount === 0
    ? goalText
    : `${goalText}, and ${formatCount(stoppedCount, 'package', 'packages')} without a proof for another cause`;
};

const buildSummaryBlock = ({ packages, truncatedErrors }: ProveResult): Block =>
{
  return isEveryPackageAccepted(packages)
    ? buildProvedBlock({ packages: packages, state: 'done', title: 'No goal open' })
    : buildUnprovedBlock(
      packages,
      [buildAside(formatGoalCounts(packages, truncatedErrors !== undefined))],
      truncatedErrors,
    );
};

const listPackageBlocks = (packages: CrateAnswer<DetailedAnswer>[], reader: OutputReader): Block[] =>
{
  const describeAnswer = (answer: DetailedAnswer): AnswerDescription =>
  {
    return describeProofAnswer(answer, reader.isVerbose);
  };

  if (reader.form === 'person')
  {
    return listPersonPackageBlocks({
      packages: packages,
      describeAnswer: describeAnswer,
      isVerbose: reader.isVerbose,
    });
  }

  const named = packages.filter((crate) =>
  {
    return crate.answer.state === 'accepted'
      ? reader.isVerbose || formatTrust(crate.answer) !== null
      : !isUnreachedPackage(crate);
  });

  return [...listPackageLines(named, describeAnswer), ...listUnreachedBlocks(packages, true)];
};

const proveInWorkFolder = async (params: {
  opened: OpenedProofRun;
  store: PackageStore;
  proofRun: ProofRun;
  isDefaultTacticWanted: boolean;
  report: ReportCommandEvent;
}): Promise<BellResult<ProveResult>> =>
{
  const linkedPath = await prepareProofsRoot({
    projectFolderPath: params.opened.project.folderPath,
    isDefaultTacticWanted: params.isDefaultTacticWanted,
    report: params.report,
  });

  if (!linkedPath.success)
  {
    return linkedPath;
  }

  await reportIgnoredLogic({ project: params.proofRun.project, report: params.report, reportedLink: linkedPath.value });

  params.report({ kind: 'activity', label: 'Trying the goals of the project', progress: null });

  const outcome = await params.opened.proofSystem.proveProjectInDetail(params.proofRun);

  if (!outcome.success)
  {
    return outcome;
  }

  await rememberProof({
    store: params.store,
    projectFolderPath: params.opened.project.folderPath,
    provedBy: 'bell prove',
    outcome: outcome.value,
    report: params.report,
  });

  const packages = outcome.value.crates;
  const rootCrate = packages.at(-1);
  const hasOpenRootGoal = rootCrate !== undefined && countUnprovedGoals(rootCrate.answer) > 0;

  if (
    hasOpenRootGoal && linkedPath.value === null && await isProofsRootMissing(params.opened.project.folderPath)
  )
  {
    params.report({
      kind: 'notice',
      text:
        `The project has no ${PROOFS_ROOT_PATH}. Run \`bell prove --default-tactic\` to write it, so that a tactic tries every goal.`,
    });
  }

  const { truncatedErrors } = outcome.value;

  return {
    success: true,
    value: { packages: packages, ...(truncatedErrors === undefined ? {} : { truncatedErrors: truncatedErrors }) },
  };
};

export const proveCommand: Command<'prove', ProveResult> = {
  run: async (input, context) =>
  {
    return runProjectCommand({
      context: context,
      commandText: 'bell prove',
      workFolderName: 'prove',
      open: openProofRun,
      run: (opened, workFolderPath) =>
      {
        return proveInWorkFolder({
          opened: opened,
          store: context.store,
          proofRun: { ...opened.run, workFolderPath: workFolderPath, timeoutSeconds: null },
          isDefaultTacticWanted: input.options['default-tactic'],
          report: context.report,
        });
      },
    });
  },
  blocks: (result, reader) =>
  {
    return [
      buildSummaryBlock(result),
      ...listPackageBlocks(result.packages, reader),
      buildNote(parseAsideProse('Only `bell check` gives the verdict, and `bell test` runs the tests')),
      ...(isEveryPackageAccepted(result.packages) ? [buildNext({ command: 'check', text: 'get the verdict' })] : []),
    ];
  },
  exitStatus: (result) =>
  {
    if (listStoppedPackages(result.packages).length > 0)
    {
      return 1;
    }

    return isEveryPackageAccepted(result.packages) ? 0 : 2;
  },
};
