import type { BellResult } from '@rattlebell/contract/errors';
import type { ProjectManifest } from '@rattlebell/contract/manifest';

import type { CommandContext } from '../command.ts';

import { addCommand } from '../commands/add.ts';
import { installCommand } from '../commands/install.ts';
import { removeCommand } from '../commands/remove.ts';
import { updateCommand } from '../commands/update.ts';
import { buildSpecManifest } from './dependency-commands.ts';

type InstallingCommand = {
  title: string;
  run: (context: CommandContext) => Promise<BellResult<unknown>>;
  // The one the command leaves in a project that held specTwoDependenciesManifest.
  manifest: ProjectManifest;
};

export const specTwoDependenciesManifest = buildSpecManifest({ json: '^1.0.0', acme__file_path: '^2.0.0' });

const runAdd = (context: CommandContext, flag: 'allow-young' | 'unsafe' | null): Promise<BellResult<unknown>> =>
{
  return addCommand.run(
    {
      options: { 'allow-young': flag === 'allow-young', 'unsafe': flag === 'unsafe', 'allow-failed-proof': false },
      positionals: ['json@^1.2.0'],
    },
    context,
  );
};

export const installingCommands: InstallingCommand[] = [
  {
    title: 'bell add',
    run: (context) => runAdd(context, null),
    manifest: buildSpecManifest({ json: '^1.2.0', acme__file_path: '^2.0.0' }),
  },
  {
    title: 'bell add --allow-young',
    run: (context) => runAdd(context, 'allow-young'),
    manifest: buildSpecManifest({ json: '^1.2.0', acme__file_path: '^2.0.0' }),
  },
  {
    title: 'bell add --unsafe',
    run: (context) => runAdd(context, 'unsafe'),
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
    run: (context) => updateCommand.run({ options: {}, positionals: [] }, context),
    manifest: specTwoDependenciesManifest,
  },
];
