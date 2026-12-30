import type { BellResult } from '@rattlebell/contract/errors';
import type { CrateAnswer, DetailedAnswer, ProofRun, TruncatedErrors } from '@rattlebell/proof-system/proof-system';

import type { Command, ReportCommandEvent } from '../command.ts';
import type { PackageStore } from '../lib/store.ts';
import type { Block, OutputReader } from '../output/blocks.ts';
import type { AnswerDescription } from '../resolve/answer-text.ts';
import type { OpenedProofRun } from '../toolchain/project-run.ts';

import { join } from 'node:path';

import { collectEachResult } from '@rattlebell/contract/errors';
import { getRootCrate } from '@rattlebell/proof-system/proof-project';
import { DEFAULT_TACTIC_PROOFS_TEXT } from '@rattlebell/proof-system/proofs-root';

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
import { countOpenGoals, describeProofAnswer, formatTrust } from '../resolve/answer-text.ts';
import { isEveryPackageAccepted, isUnreachedPackage } from '../resolve/package-answers.ts';
import { listOpenProofsRootPaths, listProofsRootPaths } from '../resolve/proofs-roots.ts';
import { openProofRun, runProjectCommand } from '../toolchain/project-run.ts';
import { listProofAnnotations } from './proof-annotations.ts';

export type ProveResult = {
  // Absolute. In the last package alone the places are relative to this folder.
  projectFolder: string;
  truncatedErrors?: TruncatedErrors;
  // One per package of the project, each after the packages it depends on, the project itself last.
  packages: CrateAnswer<DetailedAnswer>[];
};

// Answers the entry on the way to the root of the proofs that is a link, for which it writes nothing; null when none is.
const createDefaultTacticProofs = async (params: {
  projectFolderPath: string;
  proofsRootPath: string;
  report: ReportCommandEvent;
}): Promise<BellResult<string | null>> =>
{
  const file = await createPackageFile({
    packageFolderPath: params.projectFolderPath,
    path: params.proofsRootPath,
    content: DEFAULT_TACTIC_PROOFS_TEXT,
  });

  if (!file.success)
  {
    return file;
  }

  switch (file.value.kind)
  {
    case 'created':
      params.report({
        kind: 'notice',
        text: `Wrote ${params.proofsRootPath}, whose default tactic tries every goal.`,
      });

      return { success: true, value: null };
    case 'exists':
      params.report({
        kind: 'notice',
        text: `${params.proofsRootPath} exists, so --default-tactic leaves it as it is.`,
      });

      return { success: true, value: null };
    case 'linked':
      return { success: true, value: file.value.linkedPath };
  }
};

type ProofsRoot = {
  // Relative to the project.
  path: string;
  // The entry on the way to it that is a link, relative to the project; null where none is. Nothing is written through a
  // link, so an option that writes the root helps only where none stands in the way.
  linkedPath: string | null;
};

// Reports a link in the way of the proofs of one crate, and writes their root where the option asks for it.
const prepareProofsRoot = async (params: {
  projectFolderPath: string;
  proofsRootPath: string;
  isDefaultTacticWanted: boolean;
  report: ReportCommandEvent;
}): Promise<BellResult<ProofsRoot>> =>
{
  const linkedPath = params.isDefaultTacticWanted
    ? await createDefaultTacticProofs(params)
    : await findLinkedSourcePath(params.projectFolderPath, params.proofsRootPath);

  if (!linkedPath.success)
  {
    return linkedPath;
  }

  if (linkedPath.value !== null)
  {
    params.report({
      kind: 'notice',
      text:
        `${linkedPath.value} is a link, and bell reads no link, so no proof it leads to counts. Put the files themselves in its place.`,
    });
  }

  return { success: true, value: { path: params.proofsRootPath, linkedPath: linkedPath.value } };
};

const isProofsRootMissing = async (projectFolderPath: string, proofsRootPath: string): Promise<boolean> =>
{
  const stats = await loadEntryStats(join(projectFolderPath, proofsRootPath));

  return stats.success && stats.value === null;
};

const reportMissingProofsRoots = async (params: {
  projectFolderPath: string;
  proofsRoots: ProofsRoot[];
  report: ReportCommandEvent;
}): Promise<void> =>
{
  for (const proofsRoot of params.proofsRoots)
  {
    if (proofsRoot.linkedPath === null && await isProofsRootMissing(params.projectFolderPath, proofsRoot.path))
    {
      params.report({
        kind: 'notice',
        text:
          `The project has no ${proofsRoot.path}. Run \`bell prove --default-tactic\` to write it, so that a tactic tries every goal.`,
      });
    }
  }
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
  const projectFolderPath = params.opened.project.folderPath;
  const rootCrate = getRootCrate(params.proofRun.project);
  const proofsRoots = await collectEachResult(listProofsRootPaths(rootCrate), (proofsRootPath) =>
  {
    return prepareProofsRoot({
      projectFolderPath: projectFolderPath,
      proofsRootPath: proofsRootPath,
      isDefaultTacticWanted: params.isDefaultTacticWanted,
      report: params.report,
    });
  });

  if (!proofsRoots.success)
  {
    return proofsRoots;
  }

  await reportIgnoredLogic({
    project: params.proofRun.project,
    report: params.report,
    reportedLinks: proofsRoots.value.flatMap(({ linkedPath }) => linkedPath === null ? [] : [linkedPath]),
  });

  params.report({ kind: 'activity', label: 'Trying the goals of the project', progress: null });

  const outcome = await params.opened.proofSystem.proveProjectInDetail(params.proofRun);

  if (!outcome.success)
  {
    return outcome;
  }

  await rememberProof({
    store: params.store,
    projectFolderPath: projectFolderPath,
    provedBy: 'bell prove',
    outcome: outcome.value,
    report: params.report,
  });

  const packages = outcome.value.crates;
  const { truncatedErrors } = outcome.value;
  const rootAnswer = packages.at(-1)?.answer ?? null;
  const openPaths = rootAnswer === null ? [] : listOpenProofsRootPaths({
    rootCrate: rootCrate,
    answer: rootAnswer,
    areErrorsTruncated: truncatedErrors !== undefined,
  });

  await reportMissingProofsRoots({
    projectFolderPath: projectFolderPath,
    proofsRoots: proofsRoots.value.filter((proofsRoot) => openPaths.includes(proofsRoot.path)),
    report: params.report,
  });

  return {
    success: true,
    value: {
      projectFolder: projectFolderPath,
      packages: packages,
      ...(truncatedErrors === undefined ? {} : { truncatedErrors: truncatedErrors }),
    },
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
  annotations: listProofAnnotations,
  exitStatus: (result) =>
  {
    if (listStoppedPackages(result.packages).length > 0)
    {
      return 1;
    }

    return isEveryPackageAccepted(result.packages) ? 0 : 2;
  },
};
