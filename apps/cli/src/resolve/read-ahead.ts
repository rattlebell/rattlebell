import { getOrBuildValue } from '@rattlebell/resolver/get-or-build-value';

// Limit extra requests. A read the caller needs now always goes first, even where all these slots are taken.
const EXTRA_READ_COUNT = 8;

export type ReadAhead<TItem, TAnswer> = {
  // Each key loads once; a later call takes the answer of the first, a failure too.
  load: (item: TItem) => Promise<TAnswer>;
  // Reads the items in their order, as far as nobody asked for them before, and answers those it newly took.
  start: (items: Iterable<TItem>) => TItem[];
  finish: () => Promise<void>;
};

// A hint can be stale. Keep each answer for the caller, which alone decides which ones count. Stop starting requests
// when the caller ends and let those already running finish their store writes before the command returns.
export const createReadAhead = <TItem, TAnswer>(params: {
  load: (item: TItem) => Promise<TAnswer>;
  getKey: (item: TItem) => string;
  // Of the items that start passes over.
  knownKeys: Set<string>;
}): ReadAhead<TItem, TAnswer> =>
{
  const answers = new Map<string, Promise<TAnswer>>();
  const waiting = new Map<string, TItem>();
  const pending = new Set<Promise<void>>();

  const load = (item: TItem): Promise<TAnswer> =>
  {
    const key = params.getKey(item);

    waiting.delete(key);

    return getOrBuildValue(answers, key, async () => params.load(item));
  };

  const fill = (): void =>
  {
    for (const item of waiting.values())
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
      // The memo keeps a rejection too. Only a caller that asks for this answer observes it.
      const read = load(item).then(done, done);
      pending.add(read);
    }
  };

  return {
    load: load,
    start: (items) =>
    {
      const taken: TItem[] = [];

      for (const item of items)
      {
        const key = params.getKey(item);

        if (!params.knownKeys.has(key) && !answers.has(key) && !waiting.has(key))
        {
          waiting.set(key, item);
          taken.push(item);
        }
      }

      fill();

      return taken;
    },
    finish: async () =>
    {
      waiting.clear();
      await Promise.all(pending);
    },
  };
};
