import type { BellError, BellErrorCode } from '@rattlebell/contract/errors';

import type { Block, NextStep, OutputReader } from './blocks.ts';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';

import { buildNext, buildNote, buildStatus, parseAsideProse, parseProse } from './blocks.ts';

// An error as a person reads it, in place of its message and its fix, which speak to an agent.
export type ErrorView = {
  headline: string;
  // What to do, or what happened, in a few sentences at most.
  sentence: string;
  // The command that follows, without the name of the program; null where none clearly does.
  next: string | null;
};

type ErrorCall = {
  // The command the person ran, without the name of the program.
  command: string;
};

type BuildErrorView = (error: BellError, call: ErrorCall) => ErrorView;

const buildView = (params: {
  headline: string;
  // The field of the error a person reads below the headline.
  sentenceField: 'message' | 'fix';
  // The command itself, once more, where the entry names none.
  next?: string;
}): BuildErrorView =>
{
  return (error, call) =>
  {
    return {
      headline: params.headline,
      sentence: error[params.sentenceField],
      next: params.next ?? call.command,
    };
  };
};

const TOOLCHAIN_INSTALL_COMMAND = 'toolchain install';

// A code whose fix differs from case to case, such as docker-run-failed, has no entry, so its own fix stands.
const errorViews: Partial<Record<BellErrorCode, BuildErrorView>> = {
  // The advice for Docker differs from system to system, which the fix alone knows.
  'docker-not-found': buildView({ headline: 'Docker is not installed', sentenceField: 'fix' }),
  // It stands for an engine that runs containers of Windows alone too.
  'docker-not-running': buildView({ headline: 'Docker is not ready', sentenceField: 'fix' }),
  'toolchain-not-pinned': () =>
  {
    return {
      headline: 'The project has no toolchain yet',
      sentence: 'Install the newest one, which also pins it',
      next: TOOLCHAIN_INSTALL_COMMAND,
    };
  },
  'toolchain-not-found': buildView({
    headline: 'The registry lists no such toolchain',
    sentenceField: 'message',
    next: 'toolchain ls',
  }),
  'toolchain-unavailable': buildView({
    headline: 'The toolchain cannot be downloaded right now',
    sentenceField: 'message',
  }),
  'proof-kit-not-found': buildView({
    headline: 'There is no proof kit for this toolchain',
    sentenceField: 'message',
    next: 'toolchain ls',
  }),
  'proof-kit-not-installed': () =>
  {
    return {
      headline: 'The proof kit of the toolchain is missing',
      sentence: 'Install the toolchain again with its proof kit',
      next: `${TOOLCHAIN_INSTALL_COMMAND} --proof-kit`,
    };
  },
  'proof-kit-unavailable': buildView({
    headline: 'The proof kit cannot be downloaded right now',
    sentenceField: 'message',
  }),
  'lockfile-frozen': (error, call) =>
  {
    const installCommand = call.command.startsWith(TOOLCHAIN_INSTALL_COMMAND) ? TOOLCHAIN_INSTALL_COMMAND : 'install';

    return {
      headline: `${LOCKFILE_FILE_NAME} may not change in this run`,
      sentence: error.message,
      next: `${installCommand} --no-frozen-lockfile`,
    };
  },
  'not-installed': buildView({ headline: 'The project needs an install', sentenceField: 'message', next: 'install' }),
  'not-logged-in': buildView({ headline: 'You are not logged in', sentenceField: 'message', next: 'login' }),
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
  // The fix of the error leaves --offline out: an agent follows it word for word, and would fall back to older answers
  // the user never chose.
  'registry-unreachable': (error, call) =>
  {
    return {
      headline: 'No answer from the network',
      sentence:
        `${error.message} Check your connection. With \`--offline\` bell takes what this machine holds, but cannot see a refusal or a yank that came after the last load`,
      next: call.command,
    };
  },
  'github-unreachable': buildView({ headline: 'GitHub does not answer right now', sentenceField: 'message' }),
  'rate-limited': buildView({ headline: 'Too many requests for now', sentenceField: 'message' }),
  'upload-failed': buildView({ headline: 'The upload was refused', sentenceField: 'message' }),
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
    ?? errorViews[params.error.code]?.(params.error, { command: params.command })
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
