import type { SourceLint } from '@rattlebell/contract/lint-command';

import { removeUnseenCharacters, toOneLine } from '@rattlebell/contract/foreign-text';
import { getLintGroupName } from '@rattlebell/contract/lint-command';
import { cutMessage } from '@rattlebell/contract/reported-text';

export type ProjectLint = {
  code: string;
  isError: boolean;
  message: string;
  place: SourceLint['place'];
};

// bell reports package-relative paths. Only attach a diagnostic to a file in that project.
const localPath = (path: string): boolean =>
{
  return !path.includes('\\') && !/^[a-z]:/iu.test(path)
    && path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
};

export const describeLint = (lint: SourceLint): ProjectLint =>
{
  const { place, suggestion } = lint;
  const message = removeUnseenCharacters(cutMessage(lint.message));
  const note = suggestion === null ? '' : `\nSuggestion: ${removeUnseenCharacters(cutMessage(suggestion))}`;

  return {
    code: toOneLine(cutMessage(lint.name)),
    isError: getLintGroupName(lint) !== 'code',
    message: message + note,
    place: place !== null && localPath(place.path) ? place : null,
  };
};
