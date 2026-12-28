import type { CheckAnswer } from './checks.ts';

import { reportedNameRefusedCharacters } from './checks.ts';
import {
  CHECK_SOURCE_MESSAGE_MAX_LENGTH,
  PLATFORM_CHECK_ASSUMPTION_MAX_COUNT,
  PLATFORM_CHECK_ASSUMPTION_NAME_MAX_LENGTH,
  PLATFORM_CHECK_GOAL_MAX_LENGTH,
} from './limits.ts';

// Brings what a tool says into the bounds of a check answer, and builds the answers that hold no verdict. Every cut is
// between two characters, never inside one.

export const cutText = (text: string, maxLength: number): string =>
{
  if (text.length <= maxLength)
  {
    return text;
  }

  const cut = text.slice(0, maxLength);

  return cut.isWellFormed() ? cut : cut.slice(0, -1);
};

export const cutMessage = (message: string): string =>
{
  return cutText(message, CHECK_SOURCE_MESSAGE_MAX_LENGTH);
};

// Keeps the end of a text, for one whose last words say the most, within the bound of a message.
export const cutToMessageEnd = (text: string): string =>
{
  const end = text.slice(-CHECK_SOURCE_MESSAGE_MAX_LENGTH);

  return end.isWellFormed() ? end : end.slice(1);
};

export const cutGoalMessage = (message: string): string =>
{
  return cutText(message, PLATFORM_CHECK_GOAL_MAX_LENGTH);
};

// Stands for a name of which the contract takes no character, so what it names is not lost.
const UNPRINTABLE_NAME = 'a name with no printable character';

export const toReportedName = (name: string): string =>
{
  const printableName = name.replaceAll(reportedNameRefusedCharacters, '');

  return printableName === '' ? UNPRINTABLE_NAME : cutText(printableName, PLATFORM_CHECK_ASSUMPTION_NAME_MAX_LENGTH);
};

export type ReportedNames = {
  names: string[];
  // False where the bounds of the contract left some out, or made two of them one.
  isComplete: boolean;
};

// Each name once, in the order given, at most as many as the contract takes.
export const toReportedNames = (names: string[]): ReportedNames =>
{
  const reportedNames = [...new Set(names.map(toReportedName))].slice(0, PLATFORM_CHECK_ASSUMPTION_MAX_COUNT);

  return { names: reportedNames, isComplete: reportedNames.length === new Set(names).size };
};

// The message says why no verdict came about, and is never empty.
export const buildNoVerdictAnswer = (message: string): CheckAnswer =>
{
  return { state: 'undecided', cause: { kind: 'no-verdict', message: cutMessage(message) } };
};

export const buildTimedOutAnswer = (timeoutSeconds: number): CheckAnswer =>
{
  return { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: timeoutSeconds } };
};
