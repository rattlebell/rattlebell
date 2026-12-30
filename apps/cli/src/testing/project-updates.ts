import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandContext } from '../command.ts';
import type { UpdateResult } from '../commands/update.ts';

import { updateCommand } from '../commands/update.ts';

// Runs bell update in a project, without each option a spec leaves out.
export const runSpecUpdate = (params: {
  context: CommandContext;
  names?: string[];
  latest?: boolean;
  weakerContracts?: false;
  dryRun?: boolean;
  check?: boolean;
}): Promise<BellResult<UpdateResult>> =>
{
  return updateCommand.run({
    options: {
      'latest': params.latest ?? false,
      'weaker-contracts': params.weakerContracts ?? null,
      'dry-run': params.dryRun ?? false,
      'check': params.check ?? false,
    },
    positionals: params.names ?? [],
  }, params.context);
};
