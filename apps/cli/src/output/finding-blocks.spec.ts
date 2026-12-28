import { describe, expect, it } from 'vitest';

import type { StatusState } from './blocks.ts';

import { buildStatus } from './blocks.ts';
import { getFindingsExitStatus, listFindingBlocks } from './finding-blocks.ts';

describe('listFindingBlocks', () =>
{
  const params = {
    state: 'attention' as const,
    formatTitle: (count: number) => `Found: ${count}`,
    buildLines: (item: string) => [item, `below ${item}`],
  };

  it('answers one block with the lines of each finding, and the note below them', () =>
  {
    expect(listFindingBlocks({ ...params, items: ['one', 'two'], note: 'A note' })).toEqual([
      buildStatus({
        state: 'attention',
        title: 'Found: 2',
        lines: ['one', 'below one', 'two', 'below two', 'A note'],
      }),
    ]);
    expect(listFindingBlocks({ ...params, items: ['one'], note: null })).toEqual([
      buildStatus({ state: 'attention', title: 'Found: 1', lines: ['one', 'below one'] }),
    ]);
  });

  it('answers no block without a finding, whatever the note', () =>
  {
    expect(listFindingBlocks({ ...params, items: [], note: 'A note' })).toEqual([]);
  });
});

describe('getFindingsExitStatus', () =>
{
  it.each<{ states: StatusState[]; status: number; }>([
    { states: [], status: 0 },
    { states: ['done', 'done'], status: 0 },
    { states: ['done', 'attention'], status: 3 },
    { states: ['attention', 'broken', 'done'], status: 2 },
  ])('answers $status for $states', (example) =>
  {
    expect(getFindingsExitStatus(example.states)).toBe(example.status);
  });
});
