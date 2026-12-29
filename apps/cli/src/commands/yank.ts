import type { BellResult } from '@rattlebell/contract/errors';
import type { YankedVersion } from '@rattlebell/contract/package-document';
import type { z } from 'zod';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { toVersionNoticeLine } from '@rattlebell/contract/foreign-text';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { publishRoutes } from '@rattlebell/contract/routes/publish';

import type { Command } from '../command.ts';

import { runLoggedInCommand } from '../lib/logged-in-command.ts';
import { formatNoticeTextFix, parseOptionRequest } from '../lib/option-request.ts';
import { formatPackageArgument, parsePackageVersionArgument } from '../lib/package-arguments.ts';
import { buildAside, buildStatus } from '../output/blocks.ts';

export type YankResult = YankedVersion;

type YankRequest = z.output<typeof publishRoutes.yankVersion.request>;

const parseYankRequest = (positionals: string[], message: string | null): BellResult<YankRequest> =>
{
  const argument = parsePackageVersionArgument(positionals, commandCatalogue.yank.usage);

  return parseOptionRequest({
    commandName: 'yank',
    example: 'bell yank @acme/file_path@1.2.0 --message "Corrupts paths on Windows; take 1.2.1."',
    requiredOptions: [
      { name: 'message', text: message, purpose: 'tells each user of the version why it is yanked' },
    ],
    fields: argument.success ? { success: true, value: { ...argument.value, message: message } } : argument,
    schema: publishRoutes.yankVersion.request,
    optionFixes: { message: formatNoticeTextFix('message') },
  });
};

export const yankCommand: Command<'yank', YankResult> = {
  run: (input, context) =>
  {
    return runLoggedInCommand({
      request: parseYankRequest(input.positionals, input.options.message),
      // The message stays a placeholder, since repeating its text would need the quoting of the user's shell.
      formatCommandLine: (request) =>
      {
        return `bell yank ${formatPackageArgument(request.name, request.version)} --message <message>`;
      },
      context: context,
      callRegistry: context.registry.publish.yankVersion,
    });
  },
  blocks: (result) =>
  {
    return [
      buildStatus({
        state: 'done',
        title: `Yanked ${formatPackageVersionDisplayName(result.name, result.version)}`,
        lines: [
          toVersionNoticeLine(result.yank.message),
          buildAside('A project that locks it still installs it, a new install does not'),
        ],
      }),
    ];
  },
};
