import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { formatPackageDisplayName } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';

import { runPublishedVersionCommand } from '../lib/published-version-command.ts';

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
        return `bell unyank ${formatPackageDisplayName(argument.name)}@${argument.version}`;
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
  text: (result) =>
  {
    return `Took back the yank of ${formatPackageDisplayName(result.name)} ${result.version}.`;
  },
};
