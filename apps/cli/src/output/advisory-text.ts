import type { Advisory } from '@rattlebell/contract/advisories';

import { multilineNoticeRefusedCharacters } from '@rattlebell/contract/package-document';

import type { Block, OutputForm, OutputReader, RichText } from './blocks.ts';

import { formatAffectedRanges } from '../lib/affected-ranges.ts';
import { toVersionNoticeLine } from '../resolve/foreign-text.ts';
import { buildAside, buildNote } from './blocks.ts';
import { formatIsoTime } from './format-iso-time.ts';

// What the author of an advisory writes, which stands before the registry gives it an id.
type AdvisoryWords = Pick<
  Advisory,
  'summary' | 'details' | 'affected' | 'severity' | 'aliases' | 'references'
>;

type AdvisoryRow = [label: string, text: string];

// Each text of a stranger stands behind a label of bell, so it passes for no other row.
const listWordRows = (words: AdvisoryWords): AdvisoryRow[] =>
{
  return [
    ['Summary', toVersionNoticeLine(words.summary)],
    ['Severity', words.severity],
    ['Affected', formatAffectedRanges(words.affected)],
    ...words.aliases.map((alias): AdvisoryRow => ['Alias', toVersionNoticeLine(alias)]),
    ...words.references.map((reference): AdvisoryRow => ['Reference', toVersionNoticeLine(reference.url)]),
  ];
};

const buildRowTable = (rows: AdvisoryRow[]): Block =>
{
  return {
    kind: 'table',
    header: null,
    rows: rows.map(([label, text]): RichText[] => [buildAside(label), text]),
  };
};

// The person form wraps no line that starts with a blank, and counts a tab as one column, so the terminal would go on at
// its left edge, where only bell writes. There each line starts with a word, and only blanks part the words.
const formatDetailsLine = (line: string, form: OutputForm): string =>
{
  return form === 'person' ? line.replaceAll(/\s/gu, ' ').trim() : line.trimEnd();
};

// No block where nothing of the details is visible.
const listDetailsBlocks = (details: string | null, form: OutputForm): Block[] =>
{
  const lines = (details ?? '')
    .replaceAll(multilineNoticeRefusedCharacters, '')
    .trim()
    .split('\n')
    .map((line) => formatDetailsLine(line, form));

  return lines.every((line) => line === '')
    ? []
    : [{ kind: 'section', title: 'Details', body: [buildNote(...lines)] }];
};

export const buildAdvisoryWordBlocks = (words: AdvisoryWords, form: OutputForm): Block[] =>
{
  return [buildRowTable(listWordRows(words)), ...listDetailsBlocks(words.details, form)];
};

// They stand in the body of the status or the section that names the advisory.
export const buildAdvisoryBlocks = (advisory: Advisory, reader: Pick<OutputReader, 'form'>): Block[] =>
{
  const withdrawnBlocks = advisory.withdrawnAt === null
    ? []
    : [
      buildNote([{
        role: 'attention',
        text: `Withdrawn ${formatIsoTime(advisory.withdrawnAt, reader)}, so it reaches no version any more`,
      }]),
    ];
  const rows: AdvisoryRow[] = [
    ...listWordRows(advisory),
    ['Published', formatIsoTime(advisory.publishedAt, reader)],
    ['Changed', formatIsoTime(advisory.changedAt, reader)],
  ];

  return [...withdrawnBlocks, buildRowTable(rows), ...listDetailsBlocks(advisory.details, reader.form)];
};
