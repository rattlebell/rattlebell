import type { BellResult } from '@rattlebell/contract/errors';

import type { ForeignFiles, ForeignPackage } from './foreign-package.ts';

export const readCargoRattlePackage = (files: ForeignFiles): BellResult<ForeignPackage> =>
{
  throw new Error(`No reader takes ${files[0].path} yet.`);
};
