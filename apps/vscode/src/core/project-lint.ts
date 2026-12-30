import type { SourceLint } from '@rattlebell/contract/lint-command';

import { removeUnseenCharacters, toOneLine } from '@rattlebell/contract/foreign-text';
import { getLintGroupName } from '@rattlebell/contract/lint-command';
import { cutMessage } from '@rattlebell/contract/reported-text';

import type { ProjectProblem } from './project-problem.ts';

import { localPlace } from './project-problem.ts';

export const describeLint = (lint: SourceLint): ProjectProblem =>
{
  const { place, suggestion } = lint;
  const message = removeUnseenCharacters(cutMessage(lint.message));
  const note = suggestion === null ? '' : `\nSuggestion: ${removeUnseenCharacters(cutMessage(suggestion))}`;

  return {
    code: toOneLine(cutMessage(lint.name)),
    isError: getLintGroupName(lint) !== 'code',
    message: message + note,
    place: localPlace(place),
  };
};
