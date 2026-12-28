import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { z } from 'zod';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { toVersionNoticeLine } from '@rattlebell/contract/foreign-text';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { publishRoutes } from '@rattlebell/contract/routes/publish';
import { DEPRECATED_VERSION_INSTALLS_TEXT } from '@rattlebell/contract/version-notice-text';

import type { Command } from '../command.ts';

import { callDeprecationRoute } from '../lib/deprecation-command.ts';
import { runLoggedInCommand } from '../lib/logged-in-command.ts';
import { formatOtherNoticeFix } from '../lib/missing-route.ts';
import { formatNoticeTextFix, parseOptionRequest } from '../lib/option-request.ts';
import {
  formatPackageArgument,
  parseArgumentPackageName,
  parsePackageRangeArgument,
} from '../lib/package-arguments.ts';
import { formatReachedVersions } from '../lib/reached-versions.ts';
import { quoteShellArgument } from '../lib/shell-arguments.ts';
import { buildAside, buildStatus } from '../output/blocks.ts';

export type DeprecateResult = z.output<typeof publishRoutes.deprecateVersions.response>;

type DeprecateRequest = z.output<typeof publishRoutes.deprecateVersions.request>;

const parseSuccessor = (text: string | null): BellResult<PackageName | null> =>
{
  return text === null ? { success: true, value: null } : parseArgumentPackageName(text);
};

type DeprecateArguments = {
  positionals: string[];
  message: string | null;
  successor: string | null;
};

const parseDeprecateFields = (
  params: DeprecateArguments,
): BellResult<Omit<DeprecateRequest, 'message'> & { message: string | null; }> =>
{
  const argument = parsePackageRangeArgument(params.positionals, commandCatalogue.deprecate.usage);

  if (!argument.success)
  {
    return argument;
  }

  const successor = parseSuccessor(params.successor);

  if (!successor.success)
  {
    return successor;
  }

  return { success: true, value: { ...argument.value, message: params.message, successor: successor.value } };
};

const parseDeprecateRequest = (params: DeprecateArguments): BellResult<DeprecateRequest> =>
{
  return parseOptionRequest({
    commandName: 'deprecate',
    example: 'bell deprecate @acme/http --message "No longer maintained." --successor @acme/fetch',
    requiredOptions: [
      {
        name: 'message',
        text: params.message,
        purpose: 'tells each user of the package why not to use it any more',
      },
    ],
    fields: parseDeprecateFields(params),
    schema: publishRoutes.deprecateVersions.request,
    optionFixes: {
      message: formatNoticeTextFix('message'),
      successor:
        'Name another package after --successor, or leave the option out when no package takes its place, then run the command again.',
    },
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

export const deprecateCommand: Command<'deprecate', DeprecateResult> = {
  run: (input, context) =>
  {
    return runLoggedInCommand({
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
          unsupportedFix: formatOtherNoticeFix(formatPackageDisplayName(request.name)),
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
