import type { BellResult } from '@rattlebell/contract/errors';
import type { z } from 'zod';

import { loadEveryCursorPage } from '@rattlebell/contract/client';

// Every page of a route whose cursors are offsets. A cursor that leads no further is an error, since following it would
// never end.
export const loadOffsetPages = <TPage extends { nextCursor: string | null; }>(params: {
  loadPage: (cursor: string | null) => Promise<BellResult<TPage>>;
  // That of the request of the route.
  cursorSchema: z.ZodType<number | null>;
  // What a reader does about a cursor that leads no further.
  fix: string;
}): Promise<BellResult<TPage[]>> =>
{
  return loadEveryCursorPage({
    loadPage: async (cursor): Promise<BellResult<TPage>> =>
    {
      const page = await params.loadPage(cursor);

      if (!page.success)
      {
        return page;
      }

      const next = params.cursorSchema.safeParse(page.value.nextCursor);

      if (!next.success || (next.data !== null && next.data <= Number(cursor)))
      {
        return {
          success: false,
          error: {
            code: 'internal',
            message: 'The registry gave no usable cursor for the next page of the search.',
            fix: params.fix,
          },
        };
      }

      return page;
    },
    pickItems: (page) => [page],
  });
};
