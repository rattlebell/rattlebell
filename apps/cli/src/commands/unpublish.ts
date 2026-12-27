import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';

import { formatPackageArgument } from '../lib/package-arguments.ts';
import { runPublishedVersionCommand } from '../lib/published-version-command.ts';
import { buildAside, buildStatus } from '../output/blocks.ts';

export type UnpublishResult = {
  name: PackageName;
  version: Version;
};

export const unpublishCommand: Command<'unpublish', UnpublishResult> = {
  run: async (input, context) =>
  {
    const unpublishAnswer = await runPublishedVersionCommand({
      positionals: input.positionals,
      usage: commandCatalogue.unpublish.usage,
      formatCommandLine: (argument) =>
      {
        return `bell unpublish ${formatPackageArgument(argument.name, argument.version)}`;
      },
      context: context,
      callRegistry: (argument) =>
      {
        return context.registry.publish.unpublishVersion({ name: argument.name, version: argument.version });
      },
    });

    if (!unpublishAnswer.success)
    {
      return unpublishAnswer;
    }

    return {
      success: true,
      value: { name: unpublishAnswer.value.name, version: unpublishAnswer.value.version },
    };
  },
  blocks: (result) =>
  {
    return [
      buildStatus({
        state: 'done',
        title: `Unpublished ${formatPackageVersionDisplayName(result.name, result.version)}`,
        lines: [buildAside('Its number stays taken, so a fix needs a higher version')],
      }),
    ];
  },
};
