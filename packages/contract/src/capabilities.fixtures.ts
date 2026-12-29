import type { ReadableFunction } from './capabilities.ts';

// One that does nothing, but for the fields.
export const buildSpecReadableFunction = (path: string, fields: Partial<ReadableFunction> = {}): ReadableFunction =>
{
  return {
    path: path,
    place: { path: 'src/lib.rt', line: 1, column: 1 },
    io: 'none',
    isForeignCode: false,
    isComplete: true,
    ...fields,
  };
};
