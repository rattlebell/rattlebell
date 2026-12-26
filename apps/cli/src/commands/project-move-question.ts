import type { CompilerPin } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { isDeepStrictEqual } from 'node:util';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';

import type { AskPerson, PersonQuestion } from '../command.ts';
import type { ProjectMove } from '../resolve/project-move.ts';
import type { LoadToolchains } from './toolchain-entry.ts';

import { loadProjectFilesToMove } from '../lib/project-files.ts';
import { buildAside, buildNote, buildStatus } from '../output/blocks.ts';
import { hasOldProjectFile } from '../resolve/project-move.ts';
import { loadNewestPin } from './toolchain-entry.ts';
import {
  buildChangedProjectError,
  buildUnconfirmedStepError,
  formatUnconfirmingAnswer,
  isYesAnswer,
} from './unconfirmed-step.ts';

const SHORT_COMMIT_LENGTH = 7;

export const formatShortCommit = (commit: string): string =>
{
  return commit.slice(0, SHORT_COMMIT_LENGTH);
};

type PinMove = {
  oldPin: string;
  newPin: CompilerPin;
};

const buildPinQuestion = (pin: PinMove, hasOldLockfile: boolean): PersonQuestion =>
{
  const lockfileNotes = hasOldLockfile
    ? [buildNote(buildAside(`${LOCKFILE_FILE_NAME} has an old format too, so every dependency resolves anew`))]
    : [];

  return {
    blocks: [
      buildStatus({
        state: 'attention',
        title: 'Your compiler pin uses an old format',
        body: [
          buildNote(
            `${formatShortCommit(pin.oldPin)}  →  ${pin.newPin}`,
            buildAside('newest release in the registry'),
          ),
          ...lockfileNotes,
        ],
      }),
    ],
    question: `Update ${MANIFEST_FILE_NAME}? [Y/n]`,
  };
};

const lockfileQuestion: PersonQuestion = {
  blocks: [
    buildStatus({
      state: 'attention',
      title: 'Your lockfile uses an old format',
      body: [buildNote(buildAside('The update resolves every dependency anew'))],
    }),
  ],
  question: `Update ${LOCKFILE_FILE_NAME}? [Y/n]`,
};

const loadMoveQuestion = async (
  move: ProjectMove,
  loadToolchains: LoadToolchains,
): Promise<BellResult<PersonQuestion>> =>
{
  if (move.oldPin === null)
  {
    return { success: true, value: lockfileQuestion };
  }

  const newPin = await loadNewestPin(loadToolchains);

  return newPin.success
    ? { success: true, value: buildPinQuestion({ oldPin: move.oldPin, newPin: newPin.value }, move.hasOldLockfile) }
    : newPin;
};

// Asks the person whether the files from before bell 0.9.0 may move over, and answers the move they confirmed, null for
// a project that holds no such file.
export const confirmProjectMove = async (params: {
  askPerson: AskPerson;
  projectFolderPath: string;
  loadToolchains: LoadToolchains;
}): Promise<BellResult<ProjectMove | null>> =>
{
  const files = await loadProjectFilesToMove(params.projectFolderPath);

  if (!files.success)
  {
    return files;
  }

  const { move } = files.value;

  if (!hasOldProjectFile(move))
  {
    return { success: true, value: null };
  }

  const question = await loadMoveQuestion(move, params.loadToolchains);

  if (!question.success)
  {
    return question;
  }

  const answer = await params.askPerson(question.value);

  if (answer !== null && (answer.trim() === '' || isYesAnswer(answer)))
  {
    return { success: true, value: move };
  }

  return {
    success: false,
    error: buildUnconfirmedStepError({
      step: `the update of ${move.oldPin === null ? LOCKFILE_FILE_NAME : MANIFEST_FILE_NAME}`,
      cause: formatUnconfirmingAnswer(answer, 'yes'),
      confirmation: 'Run `bell install` again at a terminal and answer the question with y.',
    }),
  };
};

// null while the files still hold what the person confirmed the move of.
export const findChangedMoveError = (confirmed: ProjectMove, current: ProjectMove | null): BellError | null =>
{
  if (isDeepStrictEqual(current, confirmed))
  {
    return null;
  }

  return buildChangedProjectError({
    shown: 'What the question named',
    change: current?.oldPin === confirmed.oldPin
      ? `${LOCKFILE_FILE_NAME} has another format`
      : `${MANIFEST_FILE_NAME} holds another pin`,
    fix: 'Run `bell install` again and answer its question anew.',
  });
};
