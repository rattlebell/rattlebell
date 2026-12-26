import type { BellError, BellErrorCode } from '@rattlebell/contract/errors';

import type { Block, NextStep, OutputReader } from './blocks.ts';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';

import { buildNext, buildNote, buildStatus, parseAsideProse, parseProse } from './blocks.ts';

// An error as a person reads it, in place of its message and its fix, which speak to an agent.
export type ErrorView = {
  headline: string;
  // What to do, or what happened, in one sentence.
  sentence: string;
  // The command that follows, without the name of the program; null where none clearly does.
  next: string | null;
};

type ErrorCall = {
  // The command the person ran, without the name of the program.
  command: string;
  platform: string;
};

type BuildErrorView = (error: BellError, call: ErrorCall) => ErrorView;

const buildUnavailableView = (headline: string): BuildErrorView =>
{
  return (error, call) =>
  {
    return { headline: headline, sentence: error.message, next: call.command };
  };
};

const TOOLCHAIN_INSTALL_COMMAND = 'toolchain install';

const errorViews: Partial<Record<BellErrorCode, BuildErrorView>> = {
  'docker-not-found': (_, call) =>
  {
    return {
      headline: 'Docker is not installed',
      sentence: call.platform === 'linux'
        ? 'Install Docker Engine, then run it again'
        : 'Install Docker Desktop, then run it again',
      next: call.command,
    };
  },
  'docker-not-running': (_, call) =>
  {
    return {
      headline: 'Docker is not running',
      sentence: call.platform === 'linux'
        ? 'Start Docker, or add your user to the group docker, then run it again'
        : 'Start Docker Desktop, then run it again',
      next: call.command,
    };
  },
  'docker-run-failed': (_, call) =>
  {
    return {
      headline: 'Docker could not start the container',
      sentence: 'What Docker printed stands above',
      next: call.command,
    };
  },
  'toolchain-not-pinned': () =>
  {
    return {
      headline: 'The project has no toolchain yet',
      sentence: 'Install the newest one, which also pins it',
      next: TOOLCHAIN_INSTALL_COMMAND,
    };
  },
  'toolchain-not-installed': (error) =>
  {
    return {
      headline: 'The toolchain of the project is not ready',
      sentence: error.message,
      next: TOOLCHAIN_INSTALL_COMMAND,
    };
  },
  'toolchain-not-found': (error) =>
  {
    return { headline: 'The registry lists no such toolchain', sentence: error.message, next: 'toolchain ls' };
  },
  'toolchain-unavailable': buildUnavailableView('The toolchain cannot be downloaded right now'),
  'proof-kit-not-found': (error) =>
  {
    return { headline: 'There is no proof kit for this toolchain', sentence: error.message, next: 'toolchain ls' };
  },
  'proof-kit-not-installed': () =>
  {
    return {
      headline: 'The proof kit of the toolchain is missing',
      sentence: 'Install the toolchain again with its proof kit',
      next: `${TOOLCHAIN_INSTALL_COMMAND} --proof-kit`,
    };
  },
  'proof-kit-unavailable': buildUnavailableView('The proof kit cannot be downloaded right now'),
  'lockfile-frozen': (error, call) =>
  {
    const installCommand = call.command.startsWith(TOOLCHAIN_INSTALL_COMMAND) ? TOOLCHAIN_INSTALL_COMMAND : 'install';

    return {
      headline: `${LOCKFILE_FILE_NAME} may not change in this run`,
      sentence: error.message,
      next: `${installCommand} --no-frozen-lockfile`,
    };
  },
  'not-installed': () =>
  {
    return {
      headline: 'The dependencies are not installed',
      sentence: `Install what ${MANIFEST_FILE_NAME} asks for first`,
      next: 'install',
    };
  },
  'not-logged-in': (error) =>
  {
    return { headline: 'You are not logged in', sentence: error.message, next: 'login' };
  },
  'unauthenticated': () =>
  {
    return {
      headline: 'The registry does not accept your login',
      sentence: 'Your token expired or was revoked, so log in again',
      next: 'login',
    };
  },
  'device-code-expired': () =>
  {
    return {
      headline: 'Nobody approved the code in time',
      sentence: 'Log in again and approve the new code in the browser',
      next: 'login',
    };
  },
  'registry-unreachable': (error, call) =>
  {
    return {
      headline: 'No answer from the network',
      sentence: `${error.message} Check your connection`,
      next: call.command,
    };
  },
  'github-unreachable': buildUnavailableView('GitHub does not answer right now'),
  'rate-limited': buildUnavailableView('Too many requests for now'),
  'upload-failed': buildUnavailableView('The upload was refused'),
  'manifest-not-found': () =>
  {
    return {
      headline: `No ${MANIFEST_FILE_NAME} here`,
      sentence: 'Go to the folder of your project, or make this one a project',
      next: 'init',
    };
  },
};

const HEADLINE_END_EXPRESSION = /[.:]$/u;

// The message, and the fix below it as a side matter.
const buildMessageBlocks = (error: BellError): Block[] =>
{
  const [firstLine = '', ...furtherLines] = error.message.split('\n');

  return [
    buildStatus({
      state: 'broken',
      title: parseProse(firstLine.replace(HEADLINE_END_EXPRESSION, '')),
      // Such as a line of the sources, which stands as it is.
      lines: furtherLines,
    }),
    buildNote(parseAsideProse(error.fix)),
  ];
};

const listNextSteps = (view: ErrorView): NextStep[] =>
{
  return view.next === null ? [] : [{ command: view.next, text: null }];
};

export const buildErrorBlocks = (params: {
  error: BellError;
  // Of an error the code alone does not name; null looks the code up.
  view: ErrorView | null;
  // The command the person ran, without the name of the program.
  command: string;
  reader: OutputReader;
}): Block[] =>
{
  const view = params.view
    ?? errorViews[params.error.code]?.(params.error, { command: params.command, platform: params.reader.platform })
    ?? null;

  if (view === null)
  {
    return buildMessageBlocks(params.error);
  }

  const wholeText = params.reader.isVerbose
    ? [buildNote(parseAsideProse(params.error.message), parseAsideProse(params.error.fix))]
    : [];

  return [
    buildStatus({ state: 'broken', title: view.headline, lines: [parseProse(view.sentence)] }),
    ...wholeText,
    buildNext(...listNextSteps(view)),
  ];
};
