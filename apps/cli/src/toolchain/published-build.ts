import type { BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';
import type { ProgramName } from '@rattlebell/contract/names';

import type { CommandContext } from '../command.ts';
import type { ResolvedPackage } from '../resolve/published-package.ts';
import type { ReadyProgram } from '../resolve/published-program.ts';
import type { CompilerCommandText, CompilerRouteNative } from './host.ts';

// What a build needs of the machine and of the registry, settled before anything is downloaded.
export type PreparedBuild = {
  route: CompilerRouteNative;
  toolchain: LockedCompilerToolchain;
};

export const buildPublishedPrograms = (params: {
  context: CommandContext;
  resolved: ResolvedPackage;
  // Of its program set.
  names: ProgramName[];
  prepared: PreparedBuild;
  commandText: CompilerCommandText;
}): Promise<BellResult<ReadyProgram[]>> =>
{
  throw new Error(`Nothing builds ${params.names.join(', ')} of ${params.resolved.name} yet.`);
};
