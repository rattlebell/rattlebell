import type { CommandName } from '@rattlebell/contract/commands';
import type { BellError } from '@rattlebell/contract/errors';

import type { ErrorView } from './error-view.ts';

import { findClosestName } from '../lib/closest-name.ts';
import { GENERAL_USAGE } from './help.ts';

// Names from npm, pnpm and Cargo. These are suggestions only. In particular, never turn uninstall into install
// just because the words look alike.
const familiarCommands = new Map<string, { name: CommandName; words?: string; }>([
  ['uninstall', { name: 'remove' }],
  ['rm', { name: 'remove' }],
  ['upgrade', { name: 'update' }],
  ['up', { name: 'update' }],
  ['list', { name: 'ls' }],
  ['view', { name: 'info' }],
  ['show', { name: 'info' }],
  ['ci', { name: 'install', words: '--frozen-lockfile' }],
  ['start', { name: 'run', words: 'start' }],
  ['doc', { name: 'docs' }],
  ['clippy', { name: 'lint' }],
  ['format', { name: 'fmt' }],
]);

const findFamiliarCall = (unknownName: string, commandNames: string[], hasMachineFormFlag: boolean): string | null =>
{
  const command = familiarCommands.get(unknownName);

  if (command === undefined)
  {
    return null;
  }

  const name = hasMachineFormFlag ? `${command.name} -g` : command.name;

  if (!commandNames.includes(name))
  {
    return null;
  }

  return command.words === undefined ? name : `${name} ${command.words}`;
};

// The error of a name bell does not know, and how a person reads it, since its code says no more than that a request is
// invalid.
export const buildUnknownCommand = (
  unknownName: string,
  commandNames: string[],
  hasMachineFormFlag: boolean,
): { error: BellError; view: ErrorView; } =>
{
  const familiar = findFamiliarCall(unknownName, commandNames, hasMachineFormFlag);
  const closestName = familiar ?? findClosestName(unknownName, commandNames);
  const call = familiar !== null
    ? `Try \`bell ${familiar}\`, or call`
    : closestName === null
    ? 'Call'
    : `Run \`bell ${closestName}\`, the closest one, or call`;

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
