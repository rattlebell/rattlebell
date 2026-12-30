import type { CrateFunction } from './proof-system.ts';

import { packageNameSchema } from '@rattlebell/contract/names';

// Its crate is the first part of its path when left out, such as geometry of geometry::codec::encode.
export const buildSpecCrateFunction = (path: string, fields: Partial<CrateFunction> = {}): CrateFunction =>
{
  return {
    crateName: fields.crateName ?? packageNameSchema.parse(path.split('::')[0]),
    path: path,
    place: { path: 'src/lib.rt', line: 1, column: 1 },
    io: 'none',
    isForeignCode: false,
    isComplete: true,
    ...fields,
  };
};
