import { describe, expect, it } from 'vitest';

import type { OutputReader, StatusState } from './blocks.ts';
import type { FindingGroup, GroupedFindings } from './finding-blocks.ts';

import { buildStatus, parseAsideProse } from './blocks.ts';
import {
  formatReadList,
  formatReviewNotice,
  getFindingsExitStatus,
  getGroupedFindingsExitStatus,
  groupFindings,
  listFindingBlocks,
  listGroupedFindingBlocks,
  listUnreadBlocks,
} from './finding-blocks.ts';

type SpecFinding = {
  kind: 'cracked' | 'dull' | 'loose' | 'scratched';
  name: string;
};

const specGroups: Record<SpecFinding['kind'], FindingGroup> = {
  cracked: { state: 'broken', title: 'Cracked', note: 'Replace it with `bell add`' },
  dull: { state: 'broken', title: 'Dull', note: null },
  loose: { state: 'attention', title: 'Loose', note: null },
  scratched: { state: 'noted', title: 'Scratched', note: null },
};

const groupSpecFindings = (items: SpecFinding[]): GroupedFindings<SpecFinding>[] =>
{
  return groupFindings({ groups: specGroups, items: items, getGroupName: (finding) => finding.kind });
};

describe('groupFindings', () =>
{
  it('answers every group in the order of the record, each with its items in their own order', () =>
  {
    const looseFirst: SpecFinding = { kind: 'loose', name: 'first' };
    const cracked: SpecFinding = { kind: 'cracked', name: 'second' };
    const looseLast: SpecFinding = { kind: 'loose', name: 'third' };

    expect(groupSpecFindings([looseFirst, cracked, looseLast])).toEqual([
      { group: specGroups.cracked, items: [cracked] },
      { group: specGroups.dull, items: [] },
      { group: specGroups.loose, items: [looseFirst, looseLast] },
      { group: specGroups.scratched, items: [] },
    ]);
  });
});

describe('listGroupedFindingBlocks', () =>
{
  it('answers one block for each group with a finding, titled with its count and ended by its note', () =>
  {
    const groupedFindings = groupSpecFindings([
      { kind: 'loose', name: 'first' },
      { kind: 'cracked', name: 'second' },
      { kind: 'scratched', name: 'fourth' },
      { kind: 'loose', name: 'third' },
    ]);

    expect(listGroupedFindingBlocks({
      groupedFindings: groupedFindings,
      formatItemCount: (items) => `${items.length} found`,
      buildLines: (finding) => [finding.name],
    })).toEqual([
      buildStatus({
        state: 'broken',
        title: 'Cracked: 1 found',
        lines: ['second', parseAsideProse('Replace it with `bell add`')],
      }),
      buildStatus({ state: 'attention', title: 'Loose: 2 found', lines: ['first', 'third'] }),
      buildStatus({ state: 'attention', title: 'Scratched: 1 found', lines: ['fourth'] }),
    ]);
  });
});

describe('getGroupedFindingsExitStatus', () =>
{
  it.each<{ title: string; items: SpecFinding[]; status: number; }>([
    { title: 'no finding', items: [], status: 0 },
    { title: 'a finding that is only noted', items: [{ kind: 'scratched', name: 'first' }], status: 0 },
    { title: 'a finding that needs attention', items: [{ kind: 'loose', name: 'first' }], status: 3 },
    {
      title: 'a broken finding beside it',
      items: [{ kind: 'loose', name: 'first' }, { kind: 'dull', name: 'second' }],
      status: 2,
    },
  ])('answers $status for $title', (example) =>
  {
    expect(getGroupedFindingsExitStatus(groupSpecFindings(example.items))).toBe(example.status);
  });
});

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

describe('listUnreadBlocks', () =>
{
  it('answers one line for each reason, and each fix once below the reasons it holds for', () =>
  {
    expect(listUnreadBlocks('Could not read 4 packages', [
      { nameText: 'first', reason: 'It broke.', fix: 'Run `bell check`.' },
      { nameText: 'second', reason: 'It is gone.', fix: 'Run `bell check`.' },
      { nameText: 'third', reason: 'It broke.', fix: 'Run `bell check`.' },
      { nameText: 'fourth', reason: 'It broke.', fix: 'Wait.' },
    ])).toEqual([
      buildStatus({
        state: 'attention',
        title: 'Could not read 4 packages',
        lines: [
          'first, third: It broke.',
          'second: It is gone.',
          parseAsideProse('Fix: Run `bell check`.'),
          'fourth: It broke.',
          parseAsideProse('Fix: Wait.'),
        ],
      }),
    ]);
  });

  it('answers no block without an entry', () =>
  {
    expect(listUnreadBlocks('Could not read 0 packages', [])).toEqual([]);
  });
});

describe('formatReadList', () =>
{
  const texts = ['a', 'b', 'c', 'd', 'e', 'f'];
  const personReader: OutputReader = { form: 'person', isVerbose: false, platform: 'linux' };
  const verboseReader: OutputReader = { form: 'person', isVerbose: true, platform: 'linux' };

  it('names the first five with the count of the rest for a person, and every text with --verbose', () =>
  {
    expect(formatReadList(texts, personReader)).toBe('a, b, c, d, e, and 1 more');
    expect(formatReadList(texts, verboseReader)).toBe('a, b, c, d, e, f');
  });
});

describe('formatReviewNotice', () =>
{
  it('names the packages after the label, and answers null for none', () =>
  {
    expect(formatReviewNotice('Gained a capability', ['a 1.0.0', 'b 2.0.0'])).toBe(
      'Gained a capability: a 1.0.0; b 2.0.0',
    );
    expect(formatReviewNotice('Gained a capability', [])).toBeNull();
  });

  it('counts the packages past the limit', () =>
  {
    expect(formatReviewNotice('Weakens a contract, or may', ['a', 'b', 'c', 'd', 'e', 'f'])).toBe(
      'Weakens a contract, or may: a; b; c; d; e, and 1 more',
    );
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
