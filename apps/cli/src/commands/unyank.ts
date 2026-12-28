import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';

import { formatPackageArgument, parsePackageVersionArgument } from '../lib/package-arguments.ts';
import { runPublishedVersionCommand } from '../lib/published-version-command.ts';
import { buildStatus } from '../output/blocks.ts';

export type UnyankResult = {
  name: PackageName;
  version: Version;
};

export const unyankCommand: Command<'unyank', UnyankResult> = {
  run: async (input, context) =>
  {
    const unyankAnswer = await runPublishedVersionCommand({
      request: parsePackageVersionArgument(input.positionals, commandCatalogue.unyank.usage),
      formatCommandLine: (request) => `bell unyank ${formatPackageArgument(request.name, request.version)}`,
      context: context,
      callRegistry: context.registry.publish.unyankVersion,
    });

    if (!unyankAnswer.success)
    {
      return unyankAnswer;
    }

    return { success: true, value: { name: unyankAnswer.value.name, version: unyankAnswer.value.version } };
  },
  blocks: (result) =>
  {
    const label = formatPackageVersionDisplayName(result.name, result.version);

    return [buildStatus({ state: 'done', title: `Took back the yank of ${label}` })];
  },
};
