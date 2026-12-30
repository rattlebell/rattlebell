import type { BellResult } from '@rattlebell/contract/errors';
import type { ProjectManifest } from '@rattlebell/contract/manifest';

import type { CommandContext } from '../command.ts';

import { installCommand } from '../commands/install.ts';
import { removeCommand } from '../commands/remove.ts';
import { updateCommand } from '../commands/update.ts';
import { buildSpecManifest } from './dependency-commands.ts';
import { runSpecAdd } from './project-adds.ts';

type InstallingCommand = {
  title: string;
  run: (context: CommandContext) => Promise<BellResult<unknown>>;
  // The one the command leaves in a project that held specTwoDependenciesManifest.
  manifest: ProjectManifest;
};

export const specTwoDependenciesManifest = buildSpecManifest({ json: '^1.0.0', acme__file_path: '^2.0.0' });

const addedPositionals = ['json@^1.2.0'];

export const installingCommands: InstallingCommand[] = [
  {
    title: 'bell add',
    run: (context) => runSpecAdd({ context: context, positionals: addedPositionals }),
    manifest: buildSpecManifest({ json: '^1.2.0', acme__file_path: '^2.0.0' }),
  },
  {
    title: 'bell add --allow-young',
    run: (context) => runSpecAdd({ context: context, positionals: addedPositionals, allowsYoung: true }),
    manifest: buildSpecManifest({ json: '^1.2.0', acme__file_path: '^2.0.0' }),
  },
  {
    title: 'bell add --unsafe',
    run: (context) => runSpecAdd({ context: context, positionals: addedPositionals, isUnsafe: true }),
    manifest: buildSpecManifest({ acme__file_path: '^2.0.0' }, { unsafeDependencies: { json: '^1.2.0' } }),
  },
  {
    title: 'bell remove',
    run: (context) => removeCommand.run({ options: {}, positionals: ['acme__file_path'] }, context),
    manifest: buildSpecManifest({ json: '^1.0.0' }),
  },
  {
    title: 'bell install',
    run: (context) => installCommand.run({ options: { 'frozen-lockfile': null }, positionals: [] }, context),
    manifest: specTwoDependenciesManifest,
  },
  {
    title: 'bell update',
    run: (context) =>
    {
      return updateCommand.run({
        options: { 'latest': false, 'weaker-contracts': null, 'dry-run': false },
        positionals: [],
      }, context);
    },
    manifest: specTwoDependenciesManifest,
  },
];
