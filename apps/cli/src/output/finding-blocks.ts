import type { Block, RichText, StatusState } from './blocks.ts';

import { buildStatus } from './blocks.ts';

// One block for each kind of what a command found, with the lines of each finding; none for a kind without a finding.
export const listFindingBlocks = <TItem>(params: {
  state: 'attention' | 'broken';
  items: TItem[];
  formatTitle: (count: number) => string;
  buildLines: (item: TItem) => RichText[];
  note: RichText | null;
}): Block[] =>
{
  if (params.items.length === 0)
  {
    return [];
  }

  const lines = params.items.flatMap(params.buildLines);

  return [
    buildStatus({
      state: params.state,
      title: params.formatTitle(params.items.length),
      lines: params.note === null ? lines : [...lines, params.note],
    }),
  ];
};

// The status bell exits with for what a command found: 2 for something broken, 3 where all of it only needs attention.
// A script lets the second pass and stops at the first.
export const getFindingsExitStatus = (states: StatusState[]): 0 | 2 | 3 =>
{
  if (states.includes('broken'))
  {
    return 2;
  }

  return states.includes('attention') ? 3 : 0;
};
