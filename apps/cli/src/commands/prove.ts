import type { BellResult } from '@rattlebell/contract/errors';
import type { CrateAnswer } from '@rattlebell/proof-system/proof-system';

import type { Command, ReportCommandEvent } from '../command.ts';
import type { OpenedProofRun } from '../toolchain/project-run.ts';

import { lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import { attemptFileSystemCallTolerating, createFileWhole, createFolder } from '../lib/file-system.ts';
import { formatCount } from '../lib/format-count.ts';
import { formatCheckAnswer, formatUnprovedGoals } from '../resolve/answer-text.ts';
import { openProofRun } from '../toolchain/project-run.ts';

export type ProveResult = {
  // One per package of the project, each after the packages it depends on, the project itself last.
  packages: CrateAnswer[];
};

const COMMAND_TEXT = 'bell prove';

const PROOFS_ROOT_PATH = 'proofs/Lib.antt';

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
      toleratedSystemCodes: ['ENOENT', 'ENOTDIR'],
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

const getOpenGoalCount = (crate: CrateAnswer): number =>
{
  return crate.answer.state === 'refused' && crate.answer.cause.kind === 'goals-unproved'
    ? crate.answer.cause.goalCount
    : 0;
};

// The packages the run did not decide because it ended at what it found in another one. Nothing is wrong with them, and
// a run without that finding decides them. Empty when no finding explains why a package is undecided.
const listUnreachedPackages = (packages: CrateAnswer[]): CrateAnswer[] =>
{
  const hasFinding = packages.some(({ answer }) =>
  {
    return answer.state === 'refused' && answer.cause.kind !== 'dependency-refused';
  });

  return hasFinding ? packages.filter((crate) => crate.answer.state === 'undecided') : [];
};

// The packages without a proof for another cause than an open goal, of their own or of another package.
const listStoppedPackages = (packages: CrateAnswer[]): CrateAnswer[] =>
{
  const unreached = listUnreachedPackages(packages);

  return packages.filter((crate) =>
  {
    switch (crate.answer.state)
    {
      case 'accepted':
        return false;
      case 'refused':
        return crate.answer.cause.kind === 'source-rejected';
      case 'undecided':
        return !unreached.includes(crate);
      case 'uncheckable':
        return true;
    }
  });
};

const formatPackageText = (crate: CrateAnswer): string =>
{
  const { answer } = crate;
  const text = answer.state === 'refused' && answer.cause.kind === 'goals-unproved'
    ? formatUnprovedGoals({ cause: answer.cause, singular: 'open goal', plural: 'open goals' })
    : formatCheckAnswer(answer);

  return `${formatPackageVersionDisplayName(crate.name, crate.version)}: ${text}`;
};

const formatCountLine = (packages: CrateAnswer[]): string =>
{
  const goalCount = packages.reduce((count, crate) => count + getOpenGoalCount(crate), 0);
  const stoppedCount = listStoppedPackages(packages).length;
  const goalText = goalCount === 0 ? 'No goal open' : formatCount(goalCount, 'open goal', 'open goals');

  return stoppedCount === 0
    ? `${goalText}.`
    : `${goalText}, and ${formatCount(stoppedCount, 'package', 'packages')} without a proof for another cause.`;
};

const formatUnreachedLines = (unreached: CrateAnswer[]): string[] =>
{
  if (unreached.length === 0)
  {
    return [];
  }

  const names = unreached.map((crate) => formatPackageVersionDisplayName(crate.name, crate.version)).join(', ');

  return [
    `The proof ended there, before it decided ${formatCount(unreached.length, 'package', 'packages')}: ${names}.`,
  ];
};

const proveInWorkFolder = async (params: {
  opened: OpenedProofRun;
  workFolderPath: string;
  isDefaultTacticWanted: boolean;
  report: ReportCommandEvent;
}): Promise<BellResult<ProveResult>> =>
{
  const projectFolderPath = params.opened.project.folderPath;
  const proofsRoot = await prepareProofsRoot({
    projectFolderPath: projectFolderPath,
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

  const packages = outcome.value.crates;
  const rootCrate = packages.at(-1);
  const hasOpenRootGoal = rootCrate !== undefined && getOpenGoalCount(rootCrate) > 0;

  if (hasOpenRootGoal && !proofsRoot.value.isLinked && await isProofsRootMissing(projectFolderPath))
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
      name: 'prove',
      run: (workFolderPath) =>
      {
        return proveInWorkFolder({
          opened: opened.value,
          workFolderPath: workFolderPath,
          isDefaultTacticWanted: input.options['default-tactic'],
          report: context.report,
        });
      },
    });
  },
  text: (result) =>
  {
    const unreached = listUnreachedPackages(result.packages);
    const packageTexts = result.packages
      .filter((crate) => crate.answer.state !== 'accepted' && !unreached.includes(crate))
      .map(formatPackageText);
    const summaryLines = [
      formatCountLine(result.packages),
      ...formatUnreachedLines(unreached),
      'Only `bell check` gives the verdict.',
    ];

    return [...packageTexts, summaryLines.join('\n')].join('\n\n');
  },
  exitStatus: (result) =>
  {
    if (listStoppedPackages(result.packages).length > 0)
    {
      return 1;
    }

    return result.packages.every((crate) => crate.answer.state === 'accepted') ? 0 : 2;
  },
};
