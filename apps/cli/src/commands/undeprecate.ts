import type { publishRoutes } from '@rattlebell/contract/routes/publish';
import type { z } from 'zod';

import { commandCatalogue } from '@rattlebell/contract/commands';

import type { Command } from '../command.ts';

import { callDeprecationRoute, formatReachedVersions } from '../lib/deprecation-command.ts';
import { formatPackageArgument, parsePackageRangeArgument } from '../lib/package-arguments.ts';
import { runPublishedVersionCommand } from '../lib/published-version-command.ts';
import { quoteShellArgument } from '../lib/shell-arguments.ts';
import { buildStatus } from '../output/blocks.ts';

export type UndeprecateResult = z.output<typeof publishRoutes.undeprecateVersions.response>;

export const undeprecateCommand: Command<'undeprecate', UndeprecateResult> = {
  run: (input, context) =>
  {
    return runPublishedVersionCommand({
      request: parsePackageRangeArgument(input.positionals, commandCatalogue.undeprecate.usage),
      formatCommandLine: (request) =>
      {
        return `bell undeprecate ${quoteShellArgument(formatPackageArgument(request.name, request.range))}`;
      },
      context: context,
      callRegistry: (request) =>
      {
        return callDeprecationRoute({
          context: context,
          request: request,
          callRoute: context.registry.publish.undeprecateVersions,
          unsupportedFix: 'It holds no deprecation to take back either. Try again after an update of the registry.',
        });
      },
    });
  },
  blocks: (result) =>
  {
    return [buildStatus({ state: 'done', title: `Took back the deprecation of ${formatReachedVersions(result)}` })];
  },
};
