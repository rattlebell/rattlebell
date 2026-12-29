import { describe, expect, it } from 'vitest';

import type { CallQueue } from './call-queue.ts';

import { createCallQueue } from './call-queue.ts';

type SpecCall = {
  waits: string[];
  hasStarted: () => boolean;
  end: () => void;
  fail: (error: Error) => void;
  cancel: () => void;
  result: Promise<string | null>;
};

// A call whose work runs until the spec ends it.
const enqueueSpecCall = (queue: CallQueue, toolName: string): SpecCall =>
{
  const work = Promise.withResolvers<string>();
  const canceller = new AbortController();
  const waits: string[] = [];
  let started = false;

  const result = queue.runInTurn({
    toolName: toolName,
    signal: canceller.signal,
    reportWait: (runningToolName) => waits.push(runningToolName),
    runWork: () =>
    {
      started = true;

      return work.promise;
    },
  });

  return {
    waits: waits,
    hasStarted: () => started,
    end: () =>
    {
      work.resolve(toolName);
    },
    fail: work.reject,
    cancel: () =>
    {
      canceller.abort();
    },
    result: result,
  };
};

describe('createCallQueue', () =>
{
  it('runs the calls one after the other in their order, and tells each waiting one which tool runs', async () =>
  {
    const queue = createCallQueue();
    const prove = enqueueSpecCall(queue, 'prove');
    const check = enqueueSpecCall(queue, 'check');
    const add = enqueueSpecCall(queue, 'add_package');

    expect(check.waits).toEqual(['prove']);

    prove.end();

    expect(await prove.result).toBe('prove');
    await Promise.resolve();
    expect([check.hasStarted(), add.hasStarted()]).toEqual([true, false]);
    expect(add.waits).toEqual(['prove', 'check']);

    check.end();

    expect(await check.result).toBe('check');

    add.end();

    expect(await add.result).toBe('add_package');
    expect(prove.waits).toEqual([]);
  });

  it('takes a call out at its cancel, before the running one ends, and never runs it', async () =>
  {
    const queue = createCallQueue();
    const prove = enqueueSpecCall(queue, 'prove');
    const cancelled = enqueueSpecCall(queue, 'check');
    const add = enqueueSpecCall(queue, 'add_package');

    cancelled.cancel();

    expect(await cancelled.result).toBeNull();

    prove.end();
    add.end();

    expect(await add.result).toBe('add_package');
    expect(cancelled.hasStarted()).toBe(false);
  });

  it('keeps the turn of a cancelled call that runs until its work ended', async () =>
  {
    const queue = createCallQueue();
    const prove = enqueueSpecCall(queue, 'prove');
    const check = enqueueSpecCall(queue, 'check');

    await Promise.resolve();
    prove.cancel();
    await new Promise(setImmediate);

    expect(check.hasStarted()).toBe(false);

    prove.end();
    check.end();

    expect(await check.result).toBe('check');
  });

  it('frees the turn of a call whose work throws', async () =>
  {
    const queue = createCallQueue();
    const broken = enqueueSpecCall(queue, 'prove');
    const check = enqueueSpecCall(queue, 'check');

    broken.fail(new Error('The work broke.'));

    await expect(broken.result).rejects.toThrow('The work broke.');

    check.end();

    expect(await check.result).toBe('check');
  });
});
