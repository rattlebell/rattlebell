import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';

import { formatPackageArgument } from '../lib/package-arguments.ts';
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
      positionals: input.positionals,
      usage: commandCatalogue.unyank.usage,
      formatCommandLine: (argument) =>
      {
        return `bell unyank ${formatPackageArgument(argument.name, argument.version)}`;
      },
      context: context,
      callRegistry: (argument) =>
      {
        return context.registry.publish.unyankVersion({ name: argument.name, version: argument.version });
      },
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
