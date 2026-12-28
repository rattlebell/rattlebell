import type { BellResult } from '@rattlebell/contract/errors';
import type { YankedVersion } from '@rattlebell/contract/package-document';
import type { z } from 'zod';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { publishRoutes } from '@rattlebell/contract/routes/publish';

import type { Command } from '../command.ts';

import { formatPackageArgument, parsePackageVersionArgument } from '../lib/package-arguments.ts';
import { runPublishedVersionCommand } from '../lib/published-version-command.ts';
import { buildMissingMessageError, parseVersionNoticeRequest } from '../lib/version-notice-request.ts';
import { buildAside, buildStatus } from '../output/blocks.ts';
import { toVersionNoticeLine } from '../resolve/foreign-text.ts';

export type YankResult = YankedVersion;

type YankRequest = z.output<typeof publishRoutes.yankVersion.request>;

const parseYankRequest = (positionals: string[], message: string | null): BellResult<YankRequest> =>
{
  if (message === null)
  {
    return {
      success: false,
      error: buildMissingMessageError({
        commandName: 'yank',
        messagePurpose: 'tells each user of the version why it is yanked',
        example: 'bell yank @acme/file_path@1.2.0 --message "Corrupts paths on Windows; take 1.2.1."',
      }),
    };
  }

  const argument = parsePackageVersionArgument(positionals, commandCatalogue.yank.usage);

  if (!argument.success)
  {
    return argument;
  }

  return parseVersionNoticeRequest(publishRoutes.yankVersion.request, { ...argument.value, message: message });
};

export const yankCommand: Command<'yank', YankResult> = {
  run: (input, context) =>
  {
    return runPublishedVersionCommand({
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
