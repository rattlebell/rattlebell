import type { publishRoutes } from '@rattlebell/contract/routes/publish';
import type { z } from 'zod';

import { commandCatalogue } from '@rattlebell/contract/commands';

import type { Command } from '../command.ts';

import { callDeprecationRoute } from '../lib/deprecation-command.ts';
import { runLoggedInCommand } from '../lib/logged-in-command.ts';
import { REGISTRY_UPDATE_FIX } from '../lib/missing-route.ts';
import { formatPackageArgument, parsePackageRangeArgument } from '../lib/package-arguments.ts';
import { formatReachedVersions } from '../lib/reached-versions.ts';
import { quoteShellArgument } from '../lib/shell-arguments.ts';
import { buildStatus } from '../output/blocks.ts';

export type UndeprecateResult = z.output<typeof publishRoutes.undeprecateVersions.response>;

export const undeprecateCommand: Command<'undeprecate', UndeprecateResult> = {
  run: (input, context) =>
  {
    return runLoggedInCommand({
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
          unsupportedFix: `It holds no deprecation to take back either. ${REGISTRY_UPDATE_FIX}`,
        });
      },
    });
  },
  blocks: (result) =>
  {
    return [buildStatus({ state: 'done', title: `Took back the deprecation of ${formatReachedVersions(result)}` })];
  },
};
