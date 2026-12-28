import type { BellResult } from '@rattlebell/contract/errors';
import type { CrateAnswer } from '@rattlebell/proof-system/proof-system';

import type { Command, ReportCommandEvent } from '../command.ts';
import type { PackageStore } from '../lib/store.ts';
import type { Block, OutputReader } from '../output/blocks.ts';
import type { OpenedProofRun } from '../toolchain/project-run.ts';

import { lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
  ABSENT_SYSTEM_CODES,
  attemptFileSystemCallTolerating,
  createFileWhole,
  createFolder,
} from '../lib/file-system.ts';
import { formatCount } from '../lib/format-count.ts';
import { rememberProof } from '../lib/known-proof.ts';
import { buildAside, buildNext, buildNote, parseAsideProse } from '../output/blocks.ts';
import {
  buildProvedBlock,
  buildUnprovedBlock,
  isEveryPackageAccepted,
  isUnreachedPackage,
  listPackageLines,
  listPersonPackageBlocks,
  listUnreachedBlocks,
} from '../output/proof-report.ts';
import { countUnprovedGoals, describeProofAnswer, formatTrust } from '../resolve/answer-text.ts';
import { openProofRun } from '../toolchain/project-run.ts';

export type ProveResult = {
  // One per package of the project, each after the packages it depends on, the project itself last.
  packages: CrateAnswer[];
};

const COMMAND_TEXT = 'bell prove';

const PROOFS_ROOT_PATH = 'proofs/Lib.antt';

// Laid out as the formatter does it, so a fresh file passes bell fmt --check.
const DEFAULT_TACTIC_PROOFS_TEXT = `from RattleGenerated.Prelude use ThisTarget
mod proofs ⦃this_target : ThisTarget⦄ where
pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic
`;

// The first entry on the way to a source of a package that is a link, relative to the package; null when none is. The
// proof system takes neither a link nor what it leads to.
const findLinkedSourcePath = async (
  packageFolderPath: string,
  sourcePath: string,
): Promise<BellResult<string | null>> =>
{
  const segments = sourcePath.split('/');
  const entryPaths = segments.map((_, i) => segments.slice(0, i + 1).join('/'));

  for (const entryPath of entryPaths)
  {
    const path = join(packageFolderPath, entryPath);
    const stats = await attemptFileSystemCallTolerating({
      action: 'read',
      path: path,
      toleratedSystemCodes: ABSENT_SYSTEM_CODES,
      call: () => lstat(path),
    });

    if (!stats.success)
    {
      return stats;
    }

    if (stats.value?.isSymbolicLink() === true)
    {
      return { success: true, value: entryPath };
    }
  }

  return { success: true, value: null };
};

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

type ProofsRoot = {
  // Nothing is written through a link, so an option that writes the root helps only where none stands in the way.
  isLinked: boolean;
};

// Reports a link in the way of the proofs, and writes their root where the option asks for it.
const prepareProofsRoot = async (params: {
  projectFolderPath: string;
  isDefaultTacticWanted: boolean;
  report: ReportCommandEvent;
}): Promise<BellResult<ProofsRoot>> =>
{
  const linkedPath = await findLinkedSourcePath(params.projectFolderPath, PROOFS_ROOT_PATH);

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

    return { success: true, value: { isLinked: true } };
  }

  if (params.isDefaultTacticWanted)
  {
    const created = await createDefaultTacticProofs(params.projectFolderPath, params.report);

    if (!created.success)
    {
      return created;
    }
  }

  return { success: true, value: { isLinked: false } };
};

const isProofsRootMissing = async (projectFolderPath: string): Promise<boolean> =>
{
  const path = join(projectFolderPath, PROOFS_ROOT_PATH);
  const stats = await attemptFileSystemCallTolerating({
    action: 'read',
    path: path,
    toleratedSystemCodes: ['ENOENT'],
    call: () => lstat(path),
  });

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

const formatGoalCounts = (packages: CrateAnswer[]): string =>
{
  const goalCount = packages.reduce((count, crate) => count + countUnprovedGoals(crate.answer), 0);
  const stoppedCount = listStoppedPackages(packages).length;
  const goalText = goalCount === 0 ? 'No goal open' : formatCount(goalCount, 'open goal', 'open goals');

  return stoppedCount === 0
    ? goalText
    : `${goalText}, and ${formatCount(stoppedCount, 'package', 'packages')} without a proof for another cause`;
};

const buildSummaryBlock = (packages: CrateAnswer[]): Block =>
{
  return isEveryPackageAccepted(packages)
    ? buildProvedBlock({ packages: packages, state: 'done', title: 'No goal open' })
    : buildUnprovedBlock(packages, [buildAside(formatGoalCounts(packages))]);
};

const listPackageBlocks = (packages: CrateAnswer[], reader: OutputReader): Block[] =>
{
  if (reader.form === 'person')
  {
    return listPersonPackageBlocks({
      packages: packages,
      describeAnswer: describeProofAnswer,
      isVerbose: reader.isVerbose,
    });
  }

  const named = packages.filter((crate) =>
  {
    return crate.answer.state === 'accepted'
      ? reader.isVerbose || formatTrust(crate.answer) !== null
      : !isUnreachedPackage(crate);
  });

  return [...listPackageLines(named, describeProofAnswer), ...listUnreachedBlocks(packages, true)];
};

const proveInWorkFolder = async (params: {
  opened: OpenedProofRun;
  store: PackageStore;
  workFolderPath: string;
  isDefaultTacticWanted: boolean;
  report: ReportCommandEvent;
}): Promise<BellResult<ProveResult>> =>
{
  const proofsRoot = await prepareProofsRoot({
    projectFolderPath: params.opened.project.folderPath,
    isDefaultTacticWanted: params.isDefaultTacticWanted,
    report: params.report,
  });

  if (!proofsRoot.success)
  {
    return proofsRoot;
  }

  params.report({ kind: 'activity', label: 'Trying the goals of the project', progress: null });

  const outcome = await params.opened.proofSystem.proveProject({
    ...params.opened.run,
    workFolderPath: params.workFolderPath,
    timeoutSeconds: null,
  });

  if (!outcome.success)
  {
    return outcome;
  }

  await rememberProof({
    store: params.store,
    projectFolderPath: params.opened.project.folderPath,
    provedBy: COMMAND_TEXT,
    outcome: outcome.value,
    report: params.report,
  });

  const packages = outcome.value.crates;
  const rootCrate = packages.at(-1);
  const hasOpenRootGoal = rootCrate !== undefined && countUnprovedGoals(rootCrate.answer) > 0;

  if (
    hasOpenRootGoal && !proofsRoot.value.isLinked && await isProofsRootMissing(params.opened.project.folderPath)
  )
  {
    params.report({
      kind: 'notice',
      text:
        `The project has no ${PROOFS_ROOT_PATH}. Run \`${COMMAND_TEXT} --default-tactic\` to write it, so that a tactic tries every goal.`,
    });
  }

  return { success: true, value: { packages: packages } };
};

export const proveCommand: Command<'prove', ProveResult> = {
  run: async (input, context) =>
  {
    const opened = await openProofRun({ context: context, commandText: COMMAND_TEXT });

    if (!opened.success)
    {
      return opened;
    }

    return context.store.runInProjectWorkFolder({
      projectFolderPath: opened.value.project.folderPath,
      workFolder: { name: 'prove', holderText: COMMAND_TEXT },
      commandText: COMMAND_TEXT,
      run: (workFolderPath) =>
      {
        return proveInWorkFolder({
          opened: opened.value,
          store: context.store,
          workFolderPath: workFolderPath,
          isDefaultTacticWanted: input.options['default-tactic'],
          report: context.report,
        });
      },
    });
  },
  blocks: (result, reader) =>
  {
    return [
      buildSummaryBlock(result.packages),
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
