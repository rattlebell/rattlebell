import { formatLimitedList } from '@rattlebell/resolver/format-limited-list';

import type { Block, DetailedLine, OutputReader, RichText, StatusState } from './blocks.ts';

import { buildStatus, parseAsideProse, shouldShowDetail } from './blocks.ts';

// A person reads this many items of a list or a group without --verbose; the rest is counted.
export const LISTED_ITEM_MAX_COUNT = 5;

// The items of a list in one line, all of them with --verbose.
export const formatReadList = (texts: string[], reader: OutputReader): string =>
{
  return formatLimitedList({
    texts: texts,
    limit: shouldShowDetail(reader) ? texts.length : LISTED_ITEM_MAX_COUNT,
    separator: ', ',
  });
};

// The line a review states before the files of the project are written; null where it names no package.
export const formatReviewNotice = (label: string, packageTexts: string[]): string | null =>
{
  if (packageTexts.length === 0)
  {
    return null;
  }

  const listText = formatLimitedList({ texts: packageTexts, limit: LISTED_ITEM_MAX_COUNT, separator: '; ' });

  return `${label}: ${listText}`;
};

export type FindingGroup = {
  // broken ends the command with 2, attention with 3, and done with 0. noted shows as attention and leaves the status as
  // it is.
  state: 'done' | 'noted' | 'attention' | 'broken';
  title: string;
  note: string | null;
};

export type GroupedFindings<TItem> = {
  group: FindingGroup;
  // Empty where the command found nothing of the group.
  items: TItem[];
};

// Every group in the order of the record, which is the order they are shown in.
export const groupFindings = <TName extends string, TItem>(params: {
  groups: Record<TName, FindingGroup>;
  items: TItem[];
  getGroupName: (item: TItem) => TName;
}): GroupedFindings<TItem>[] =>
{
  return Object.entries<FindingGroup>(params.groups).map(([name, group]) =>
  {
    return { group: group, items: params.items.filter((item) => params.getGroupName(item) === name) };
  });
};

// The block of one kind of what a command found, with the lines of each finding; none where it found nothing of it.
export const listFindingBlocks = <TItem>(params: {
  state: FindingGroup['state'];
  items: TItem[];
  formatTitle: (count: number) => string;
  buildLines: (item: TItem) => (RichText | DetailedLine)[];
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
      state: params.state === 'noted' ? 'attention' : params.state,
      title: params.formatTitle(params.items.length),
      lines: params.note === null ? lines : [...lines, params.note],
    }),
  ];
};

export const listGroupedFindingBlocks = <TItem>(params: {
  groupedFindings: GroupedFindings<TItem>[];
  // Reads the items, since two of them may count as one, such as two findings of one package.
  formatItemCount: (items: TItem[]) => string;
  buildLines: (item: TItem) => (RichText | DetailedLine)[];
}): Block[] =>
{
  return params.groupedFindings.flatMap(({ group, items }) =>
  {
    return listFindingBlocks({
      state: group.state,
      items: items,
      formatTitle: () => `${group.title}: ${params.formatItemCount(items)}`,
      buildLines: params.buildLines,
      note: group.note === null ? null : parseAsideProse(group.note),
    });
  });
};

// A package a review could not judge.
export type UnreadEntry = {
  // How the review names the package.
  nameText: string;
  reason: string;
  // A sentence, which can hold a command in backticks.
  fix: string;
};

// Each fix once, below one line for each reason it holds for, which names every package of that reason.
export const listUnreadBlocks = (title: string, entries: UnreadEntry[]): Block[] =>
{
  return listFindingBlocks({
    state: 'attention',
    items: [...Map.groupBy(entries, (entry) => entry.fix)],
    formatTitle: () => title,
    buildLines: ([fix, fixedEntries]): RichText[] =>
    {
      const reasonLines = [...Map.groupBy(fixedEntries, (entry) => entry.reason)].map(([reason, group]) =>
      {
        return `${group.map((entry) => entry.nameText).join(', ')}: ${reason}`;
      });

      return [...reasonLines, parseAsideProse(`Fix: ${fix}`)];
    },
    note: null,
  });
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

export const getGroupedFindingsExitStatus = <TItem>(groupedFindings: GroupedFindings<TItem>[]): 0 | 2 | 3 =>
{
  return getFindingsExitStatus(groupedFindings.flatMap(({ group, items }) =>
  {
    return items.length === 0 || group.state === 'noted' ? [] : [group.state];
  }));
};
