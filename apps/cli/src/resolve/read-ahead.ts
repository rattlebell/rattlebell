import type { PackageName } from '@rattlebell/contract/names';

import { memoizeLoad } from '@rattlebell/resolver/memoize-load';

import type { LoadDocument } from './resolve.ts';

// Limit extra requests. A read the search needs now always goes first, even where all these slots are taken.
const EXTRA_READ_COUNT = 8;

export type DocumentReader = {
  loadDocument: LoadDocument;
  start: (names: Iterable<PackageName>) => void;
  finish: () => Promise<void>;
};

// A hint can be stale. Keep each answer for the search, which alone decides which ones count. Stop starting
// requests when the search ends and let those already running finish their store writes before the command returns.
export const createDocumentReader = (load: LoadDocument, fixedNames: Set<PackageName>): DocumentReader =>
{
  const started = new Set(fixedNames);
  const waiting = new Set<PackageName>();
  const pending = new Set<Promise<void>>();
  const loadDocument = memoizeLoad(async (name) =>
  {
    started.add(name);
    waiting.delete(name);

    return load(name);
  });

  const fill = (): void =>
  {
    for (const name of waiting)
    {
      if (pending.size >= EXTRA_READ_COUNT)
      {
        return;
      }

      const done = (): void =>
      {
        pending.delete(read);
        fill();
      };
      // The memo keeps a rejection too. Only a search that asks for this document observes it.
      const read = loadDocument(name).then(done, done);
      pending.add(read);
    }
  };

  return {
    loadDocument: loadDocument,
    start: (names) =>
    {
      for (const name of names)
      {
        if (!started.has(name))
        {
          waiting.add(name);
        }
      }

      fill();
    },
    finish: async () =>
    {
      waiting.clear();
      await Promise.all(pending);
    },
  };
};
