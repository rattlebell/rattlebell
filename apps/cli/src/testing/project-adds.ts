import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandContext } from '../command.ts';
import type { AddResult } from '../commands/add.ts';

import { addCommand } from '../commands/add.ts';

// Runs bell add in a project, without each option a spec leaves out.
export const runSpecAdd = (params: {
  context: CommandContext;
  positionals: string[];
  path?: string;
  allowsYoung?: boolean;
  isUnsafe?: boolean;
  allowsFailedProof?: boolean;
}): Promise<BellResult<AddResult>> =>
{
  return addCommand.run({
    options: {
      'path': params.path ?? null,
      'allow-young': params.allowsYoung ?? false,
      'unsafe': params.isUnsafe ?? false,
      'allow-failed-proof': params.allowsFailedProof ?? false,
    },
    positionals: params.positionals,
  }, params.context);
};
