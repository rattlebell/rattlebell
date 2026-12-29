import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { CommandContext } from '../command.ts';
import type { LoadedContracts } from '../resolve/loaded-contracts.ts';
import type { CompilerCommandText } from './host.ts';

// What a crate the project has installed offers, built with the pinned toolchain and the locked versions below it.
export const loadInstalledContracts = (params: {
  context: CommandContext;
  commandText: CompilerCommandText;
  // null for the project itself.
  name: PackageName | null;
}): Promise<BellResult<LoadedContracts>> =>
{
  return Promise.reject(new Error(`Nothing loads the contracts of ${params.name ?? 'the project'} yet.`));
};
