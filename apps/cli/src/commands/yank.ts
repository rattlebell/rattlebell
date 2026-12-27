import type { YankedVersion } from '@rattlebell/contract/package-document';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';

import { formatPackageArgument } from '../lib/package-arguments.ts';
import { runPublishedVersionCommand } from '../lib/published-version-command.ts';
import { buildAside, buildStatus } from '../output/blocks.ts';

export type YankResult = YankedVersion;

export const yankCommand: Command<'yank', YankResult> = {
  run: (input, context) =>
  {
    const message = input.options.message;

    if (message === null)
    {
      return Promise.resolve({
        success: false,
        error: {
          code: 'invalid-request',
          message: 'bell yank needs the option --message, which tells each user of the version why it is yanked.',
          fix:
            `Run it as \`${commandCatalogue.yank.usage}\`, for instance \`bell yank @acme/file_path@1.2.0 --message "Corrupts paths on Windows; take 1.2.1."\`.`,
        },
      });
    }

    // The message stays a placeholder, since repeating its text would need the quoting of the user's shell.
    return runPublishedVersionCommand({
      positionals: input.positionals,
      usage: commandCatalogue.yank.usage,
      formatCommandLine: (argument) =>
      {
        return `bell yank ${formatPackageArgument(argument.name, argument.version)} --message <message>`;
      },
      context: context,
      callRegistry: (argument) =>
      {
        return context.registry.publish.yankVersion({
          name: argument.name,
          version: argument.version,
          message: message,
        });
      },
    });
  },
  blocks: (result) =>
  {
    return [
      buildStatus({
        state: 'done',
        title: `Yanked ${formatPackageVersionDisplayName(result.name, result.version)}`,
        lines: [result.yank.message, buildAside('A project that locks it still installs it, a new install does not')],
      }),
    ];
  },
};
