import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { buildOffsetCursorSchema } from '@rattlebell/contract/routes/offset-cursor';
import { describe, expect, it } from 'vitest';

import { loadOffsetPages } from './offset-pages.ts';

type SpecPage = {
  items: string[];
  nextCursor: string | null;
};

const loadSpecPages = async (answers: BellResult<SpecPage>[]): Promise<{
  outcome: BellResult<SpecPage[]>;
  cursors: (string | null)[];
}> =>
{
  const cursors: (string | null)[] = [];
  const outcome = await loadOffsetPages({
    loadPage: (cursor) =>
    {
      const answer = answers[cursors.length];

      cursors.push(cursor);

      if (answer === undefined)
      {
        throw new Error(`The spec holds no page ${cursors.length}.`);
      }

      return Promise.resolve(answer);
    },
    cursorSchema: buildOffsetCursorSchema(200).nullable(),
    fix: 'Ask for less.',
  });

  return { outcome: outcome, cursors: cursors };
};

const buildPage = (item: string, nextCursor: string | null): BellResult<SpecPage> =>
{
  return { success: true, value: { items: [item], nextCursor: nextCursor } };
};

describe('loadOffsetPages', () =>
{
  it('answers every page in order', async () =>
  {
    const { outcome, cursors } = await loadSpecPages([
      buildPage('a', '20'),
      buildPage('b', '200'),
      buildPage('c', null),
    ]);

    expect(outcome).toEqual({
      success: true,
      value: [
        { items: ['a'], nextCursor: '20' },
        { items: ['b'], nextCursor: '200' },
        { items: ['c'], nextCursor: null },
      ],
    });
    expect(cursors).toEqual([null, '20', '200']);
  });

  it.each(['20', '10', '0', '201', 'page-3'])('stops at the cursor "%s" after 20', async (cursor) =>
  {
    const { outcome, cursors } = await loadSpecPages([buildPage('a', '20'), buildPage('b', cursor)]);

    expect(outcome).toEqual({
      success: false,
      error: {
        code: 'internal',
        message: 'The registry gave no usable cursor for the next page of the search.',
        fix: 'Ask for less.',
      },
    });
    expect(cursors).toEqual([null, '20']);
  });

  it('answers the error of a later page alone', async () =>
  {
    const error: BellError = { code: 'rate-limited', message: 'Too many requests.', fix: 'Wait a minute.' };
    const { outcome } = await loadSpecPages([buildPage('a', '20'), { success: false, error: error }]);

    expect(outcome).toEqual({ success: false, error: error });
  });
});
