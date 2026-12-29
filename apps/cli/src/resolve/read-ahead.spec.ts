import { describe, expect, it } from 'vitest';

import { packageNameSchema } from '@rattlebell/contract/names';

import { specDocumentError } from '../testing/resolver-world.ts';
import { createDocumentReader } from './read-ahead.ts';

const names = Array.from({ length: 12 }, (_, index) => packageNameSchema.parse(`package${index}`));

describe('createDocumentReader', () =>
{
  it('bounds extra requests, skips fixed names and lets a current read pass the queue', async () =>
  {
    const gate = Promise.withResolvers<void>();
    const started: string[] = [];
    const fixed = packageNameSchema.parse('local');
    const reader = createDocumentReader(async (name) =>
    {
      started.push(name);
      await gate.promise;

      return { success: false, error: specDocumentError };
    }, new Set([fixed]));
    reader.start([fixed, ...names, ...names]);

    expect(started).toEqual(names.slice(0, 8));
    const last = packageNameSchema.parse('package11');
    const answer = reader.loadDocument(last);
    expect(started).toEqual([...names.slice(0, 8), last]);
    gate.resolve();
    expect(await answer).toEqual({ success: false, error: specDocumentError });
    await reader.finish();
    expect(started.toSorted()).toEqual(names.toSorted());
  });

  it('drops queued work and waits for active reads when the search stops early', async () =>
  {
    const gate = Promise.withResolvers<void>();
    const completed: string[] = [];
    const reader = createDocumentReader(async (name) =>
    {
      await gate.promise;
      completed.push(name);

      return { success: false, error: specDocumentError };
    }, new Set());
    reader.start(names);
    const finished = reader.finish();
    gate.resolve();
    await finished;
    expect(completed).toEqual(names.slice(0, 8));
  });
});
