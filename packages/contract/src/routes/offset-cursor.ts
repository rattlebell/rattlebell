import type { z } from 'zod';

import { buildPositiveIntegerTextSchema } from '../integer-text.ts';

// The cursor of a list whose next page starts at an index of the list, as the nextCursor of the page before gave it.
// The first page takes no cursor, so none names the index 0.
export const buildOffsetCursorSchema = (maxOffset: number): z.ZodType<number, string> =>
{
  return buildPositiveIntegerTextSchema(maxOffset);
};

export const formatOffsetCursor = (offset: number): string =>
{
  return String(offset);
};
