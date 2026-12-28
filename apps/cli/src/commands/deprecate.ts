import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { z } from 'zod';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { toVersionNoticeLine } from '@rattlebell/contract/foreign-text';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { publishRoutes } from '@rattlebell/contract/routes/publish';
import { DEPRECATED_VERSION_INSTALLS_TEXT } from '@rattlebell/contract/version-notice-text';

import type { Command } from '../command.ts';

import { callDeprecationRoute, formatReachedVersions } from '../lib/deprecation-command.ts';
import {
  formatPackageArgument,
  parseArgumentPackageName,
  parsePackageRangeArgument,
} from '../lib/package-arguments.ts';
import { runPublishedVersionCommand } from '../lib/published-version-command.ts';
import { quoteShellArgument } from '../lib/shell-arguments.ts';
import { parseVersionNoticeRequest } from '../lib/version-notice-request.ts';
import { buildAside, buildStatus } from '../output/blocks.ts';

export type DeprecateResult = z.output<typeof publishRoutes.deprecateVersions.response>;

type DeprecateRequest = z.output<typeof publishRoutes.deprecateVersions.request>;

const parseSuccessor = (text: string | null): BellResult<PackageName | null> =>
{
  return text === null ? { success: true, value: null } : parseArgumentPackageName(text);
};

const parseDeprecateFields = (
  positionals: string[],
  successorText: string | null,
): BellResult<Omit<DeprecateRequest, 'message'>> =>
{
  const argument = parsePackageRangeArgument(positionals, commandCatalogue.deprecate.usage);

  if (!argument.success)
  {
    return argument;
  }

  const successor = parseSuccessor(successorText);

  if (!successor.success)
  {
    return successor;
  }

  return { success: true, value: { ...argument.value, successor: successor.value } };
};

const parseDeprecateRequest = (params: {
  positionals: string[];
  message: string | null;
  successor: string | null;
}): BellResult<DeprecateRequest> =>
{
  return parseVersionNoticeRequest({
    commandName: 'deprecate',
    messagePurpose: 'tells each user of the package why not to use it any more',
    example: 'bell deprecate @acme/http --message "No longer maintained." --successor @acme/fetch',
    schema: publishRoutes.deprecateVersions.request,
    message: params.message,
    fields: parseDeprecateFields(params.positionals, params.successor),
  });
};

// The message stays a placeholder, since repeating its text would need the quoting of the user's shell.
const formatDeprecateCommandLine = (request: DeprecateRequest): string =>
{
  const argumentText = quoteShellArgument(formatPackageArgument(request.name, request.range));
  const successorText = request.successor === null
    ? ''
    : ` --successor ${formatPackageDisplayName(request.successor)}`;

  return `bell deprecate ${argumentText} --message <text>${successorText}`;
};

const formatUnsupportedFix = (name: PackageName): string =>
{
  return `Say it in the README of the next version you publish, or yank a broken version with \`bell yank ${
    formatPackageDisplayName(name)
  }@<version> --message <message>\`. Try again after an update of the registry.`;
};

export const deprecateCommand: Command<'deprecate', DeprecateResult> = {
  run: (input, context) =>
  {
    return runPublishedVersionCommand({
      request: parseDeprecateRequest({
        positionals: input.positionals,
        message: input.options.message,
        successor: input.options.successor,
      }),
      formatCommandLine: formatDeprecateCommandLine,
      context: context,
      callRegistry: (request) =>
      {
        return callDeprecationRoute({
          context: context,
          request: request,
          callRoute: context.registry.publish.deprecateVersions,
          unsupportedFix: formatUnsupportedFix(request.name),
        });
      },
    });
  },
  blocks: (result) =>
  {
    const { message, successor } = result.deprecation;
    const successorLines = successor === null ? [] : [`Use ${formatPackageDisplayName(successor)} instead`];

    return [
      buildStatus({
        state: 'done',
        title: `Deprecated ${formatReachedVersions(result)}`,
        lines: [toVersionNoticeLine(message), ...successorLines, buildAside(DEPRECATED_VERSION_INSTALLS_TEXT)],
      }),
    ];
  },
};
