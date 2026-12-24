import type { Command } from '../command.ts';

export const proveCommand: Command<'prove', null> = {
  run: () =>
  {
    return Promise.resolve({
      success: false,
      error: {
        code: 'build-failed',
        message: 'This bell cannot run a trial yet.',
        fix: 'Run `bell check`, which proves the project in a verified build.',
      },
    });
  },
  text: () => '',
};
