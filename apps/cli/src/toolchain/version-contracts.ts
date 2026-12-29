import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import type { CommandContext } from '../command.ts';
import type { LoadedContracts } from '../resolve/loaded-contracts.ts';
import type { LoadDocument } from '../resolve/resolve.ts';
import type { LoadToolchains } from '../resolve/toolchain-lock.ts';
import type { CompilerCommandText } from './host.ts';

// What one published version offers: the document of the registry, and where it holds none, one built on this machine.
export const loadVersionContracts = (params: {
  context: CommandContext;
  commandText: CompilerCommandText;
  name: PackageName;
  // null takes the newest one.
  version: Version | null;
  // Of the project around the command; null outside one.
  lockfile: LockfileFormat2 | null;
  // One per run of a command.
  loadDocument: LoadDocument;
  // One per run of a command.
  loadToolchains: LoadToolchains;
}): Promise<BellResult<LoadedContracts>> =>
{
  return Promise.reject(new Error(`Nothing loads the contracts of ${params.name} yet.`));
};
