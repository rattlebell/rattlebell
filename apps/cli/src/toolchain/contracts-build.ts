import type { BellResult } from '@rattlebell/contract/errors';
import type { InstalledToolchain } from '@rattlebell/proof-system/proof-system';

import type { LoadedContracts } from '../resolve/loaded-contracts.ts';
import type { SourcesTexts } from './project-build.ts';
import type { CompilerRun } from './project-run.ts';

export const buildContracts = (
  params: CompilerRun<InstalledToolchain> & {
    // Absolute; the compiler works in it.
    workFolderPath: string;
    sourcesTexts: SourcesTexts;
  },
): Promise<BellResult<LoadedContracts>> =>
{
  return Promise.reject(new Error(`Nothing builds the contracts in ${params.workFolderPath} yet.`));
};
