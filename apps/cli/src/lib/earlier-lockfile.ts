import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { GitObjectId } from '@rattlebell/contract/git-source';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';

import { formatChildProcessOutcome } from '@rattlebell/child-process/child-process';
import { formatShortCommit } from '@rattlebell/contract/compilers';
import { quoteForeignText } from '@rattlebell/contract/foreign-text';
import { LOCKFILE_FILE_NAME, lockfileFormat2Schema } from '@rattlebell/contract/lockfile';

import type { CommittedFileUnsuccessful } from './committed-file.ts';
import type { FoundJsonFileOutcome } from './json-file.ts';
import type { LockfileWording } from './lockfile.ts';

import { loadCommittedFile } from './committed-file.ts';
import { ABSENT_SYSTEM_CODES, attemptFileSystemCallTolerating } from './file-system.ts';
import { loadJsonFile, parseJsonFileText } from './json-file.ts';
import { foundLockfileOutcomeToResult } from './lockfile.ts';
import { buildOptionError } from './option-request.ts';

type EarlierLockfileOriginCommit = {
  kind: 'commit';
  commit: GitObjectId;
};

type EarlierLockfileOriginFile = {
  kind: 'file';
  // Absolute.
  path: string;
};

// Where a lockfile the project had before comes from.
export type EarlierLockfileOrigin = EarlierLockfileOriginCommit | EarlierLockfileOriginFile;

type EarlierLockfile = {
  origin: EarlierLockfileOrigin;
  lockfile: LockfileFormat2;
};

const OTHER_EARLIER_LOCKFILE_TEXT = 'Name another commit, or the path of another lockfile, with `--good`';

// For an earlier lockfile the command cannot go on with.
export const OTHER_EARLIER_LOCKFILE_FIX = `${OTHER_EARLIER_LOCKFILE_TEXT}.`;

const FILE_TAKEN_TEXT = `\`--good\` takes the path of an earlier ${LOCKFILE_FILE_NAME} too`;

const buildEarlierLockfileWording = (lockfileText: string): LockfileWording =>
{
  return {
    lockfileText: lockfileText,
    damagedFix: OTHER_EARLIER_LOCKFILE_FIX,
    otherFormatFix:
      `${OTHER_EARLIER_LOCKFILE_TEXT}, one in a format this bell reads. For a lockfile of a newer bell, update bell instead.`,
  };
};

const buildNotFoundError = (message: string, fix: string): BellError =>
{
  return { code: 'earlier-lockfile-not-found', message: message, fix: fix };
};

const committedFileToError = (params: {
  committedFile: CommittedFileUnsuccessful;
  good: string;
  projectFolderPath: string;
}): BellError =>
{
  const goodText = quoteForeignText(params.good);

  switch (params.committedFile.kind)
  {
    case 'git-missing':
      return buildNotFoundError(
        `${goodText} is no file, and to read it as a commit, bell needs \`git\`, which is not on the \`PATH\`.`,
        `Install git, then run the same command again. Without git, ${FILE_TAKEN_TEXT}.`,
      );
    case 'no-repository':
      return buildNotFoundError(
        `${goodText} is no file, and it names no commit either, because the project folder ${params.projectFolderPath} is in no git repository.`,
        `Name a file: ${FILE_TAKEN_TEXT}, relative to the current folder.`,
      );
    case 'commit-unknown':
      return buildNotFoundError(
        `${goodText} is neither a file nor a commit of the git repository of ${params.projectFolderPath}.`,
        `Name a commit that \`git log\` lists, or a file: ${FILE_TAKEN_TEXT}, relative to the current folder. In a clone without its whole history, such as one of a CI job, run \`git fetch --unshallow\` first.`,
      );
    case 'file-missing':
      return buildNotFoundError(
        `The commit ${
          formatShortCommit(params.committedFile.commit)
        } holds no ${LOCKFILE_FILE_NAME} in the project folder ${params.projectFolderPath}.`,
        `Name a commit that holds one: \`git log -- ${LOCKFILE_FILE_NAME}\` in the project folder lists the commits that changed it. ${FILE_TAKEN_TEXT}.`,
      );
    case 'git-failed':
    {
      const { commandText, outcome, errorLines } = params.committedFile;
      const errorText = errorLines.length === 0 ? '' : ` It wrote ${quoteForeignText(errorLines.join(' '))}.`;

      return buildNotFoundError(
        `${goodText} is no file, and \`${commandText}\`, which was to read it as a commit in ${params.projectFolderPath}, ${
          formatChildProcessOutcome(outcome)
        }.${errorText}`,
        `Mend what git names, then run the same command again. Without git, ${FILE_TAKEN_TEXT}.`,
      );
    }
  }
};

const isRegularFile = async (path: string): Promise<BellResult<boolean>> =>
{
  const stats = await attemptFileSystemCallTolerating({
    action: 'read the type of',
    path: path,
    toleratedSystemCodes: ABSENT_SYSTEM_CODES,
    call: () => stat(path),
  });

  return stats.success ? { success: true, value: stats.value?.isFile() ?? false } : stats;
};

const outcomeToEarlierLockfile = (params: {
  origin: EarlierLockfileOrigin;
  lockfileText: string;
  outcome: FoundJsonFileOutcome<LockfileFormat2>;
}): BellResult<EarlierLockfile> =>
{
  const lockfile = foundLockfileOutcomeToResult(buildEarlierLockfileWording(params.lockfileText), params.outcome);

  return lockfile.success
    ? { success: true, value: { origin: params.origin, lockfile: lockfile.value } }
    : lockfile;
};

export const loadEarlierLockfile = async (params: {
  // What the option --good holds: the path of a lockfile, relative to cwd, or else a name git takes for a commit.
  good: string;
  cwd: string;
  projectFolderPath: string;
  env: Record<string, string>;
}): Promise<BellResult<EarlierLockfile>> =>
{
  if (params.good.trim() === '')
  {
    return {
      success: false,
      error: buildOptionError({
        option: 'good',
        issueMessage: 'is empty',
        fix: `Name a commit, such as \`--good HEAD~1\`, or the path of an earlier ${LOCKFILE_FILE_NAME}.`,
      }),
    };
  }

  const filePath = resolve(params.cwd, params.good);
  const isFile = await isRegularFile(filePath);

  if (!isFile.success)
  {
    return isFile;
  }

  if (isFile.value)
  {
    const outcome = await loadJsonFile({ filePath: filePath, schema: lockfileFormat2Schema, kind: 'project' });

    // A file deleted meanwhile counts as none.
    if (outcome.kind !== 'absent')
    {
      return outcomeToEarlierLockfile({
        origin: { kind: 'file', path: filePath },
        lockfileText: filePath,
        outcome: outcome,
      });
    }
  }

  const committedFile = await loadCommittedFile({
    commitName: params.good,
    folderPath: params.projectFolderPath,
    fileName: LOCKFILE_FILE_NAME,
    env: params.env,
  });

  if (committedFile.kind !== 'found')
  {
    return {
      success: false,
      error: committedFileToError({
        committedFile: committedFile,
        good: params.good,
        projectFolderPath: params.projectFolderPath,
      }),
    };
  }

  return outcomeToEarlierLockfile({
    origin: { kind: 'commit', commit: committedFile.commit },
    lockfileText: `${LOCKFILE_FILE_NAME} of the commit ${formatShortCommit(committedFile.commit)}`,
    outcome: parseJsonFileText(committedFile.text, lockfileFormat2Schema, 'project'),
  });
};
