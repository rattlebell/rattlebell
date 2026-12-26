import type { BellError } from '@rattlebell/contract/errors';

import type { ErrorView } from './error-view.ts';

import { findClosestName } from '../lib/closest-name.ts';
import { GENERAL_USAGE } from './help.ts';

// The error of a name bell does not know, and how a person reads it, since its code says no more than that a request is
// invalid.
export const buildUnknownCommand = (
  unknownName: string,
  commandNames: string[],
): { error: BellError; view: ErrorView; } =>
{
  const closestName = findClosestName(unknownName, commandNames);
  const call = closestName === null ? 'Call' : `Run \`bell ${closestName}\`, the closest one, or call`;

  return {
    error: {
      code: 'invalid-request',
      message: `"${unknownName}" is not a command of bell.`,
      fix: `${call} bell as ${GENERAL_USAGE}, with one of these commands: ${
        commandNames.join(', ')
      }. Run bell --help for what each does.`,
    },
    view: {
      headline: `bell has no command ${unknownName}`,
      sentence: closestName === null ? 'The help lists all of them' : `Did you mean ${closestName}?`,
      next: closestName ?? 'help',
    },
  };
};
