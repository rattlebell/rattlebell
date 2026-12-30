import { describe, expect, it } from 'vitest';

import type { ReadAhead } from './read-ahead.ts';

import { createReadAhead } from './read-ahead.ts';

const items = Array.from({ length: 12 }, (_, index) => `item${index}`);

const createSpecReadAhead = (
  load: (item: string) => Promise<string>,
  knownKeys: string[] = [],
): ReadAhead<string, string> =>
{
  return createReadAhead({ load: load, getKey: (item: string) => item, knownKeys: new Set(knownKeys) });
};

describe('createReadAhead', () =>
{
  it('bounds extra requests, skips known keys and lets a current read pass the queue', async () =>
  {
    const gate = Promise.withResolvers<void>();
    const started: string[] = [];
    const reader = createSpecReadAhead(async (item) =>
    {
      started.push(item);
      await gate.promise;

      return `answer of ${item}`;
    }, ['known']);
    reader.start(['known', ...items, ...items]);

    expect(started).toEqual(items.slice(0, 8));
    const answer = reader.load('item11');
    expect(started).toEqual([...items.slice(0, 8), 'item11']);
    gate.resolve();
    expect(await answer).toBe('answer of item11');
    await reader.finish();
    expect(started.toSorted()).toEqual(items.toSorted());
  });

  it('answers each item it newly took once, and none that was loaded, runs, or waits already', async () =>
  {
    const reader = createSpecReadAhead((item) => Promise.resolve(item), ['known']);
    await reader.load('loaded');

    expect(reader.start(['known', 'loaded', ...items, ...items])).toEqual(items);
    expect(reader.start([...items, 'new'])).toEqual(['new']);
    await reader.finish();
  });

  it('drops queued work and waits for active reads when the search stops early', async () =>
  {
    const gate = Promise.withResolvers<void>();
    const completed: string[] = [];
    const reader = createSpecReadAhead(async (item) =>
    {
      await gate.promise;
      completed.push(item);

      return item;
    });
    reader.start(items);
    const finished = reader.finish();
    gate.resolve();
    await finished;
    expect(completed).toEqual(items.slice(0, 8));
  });
});
