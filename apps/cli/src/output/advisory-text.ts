import type { Advisory } from '@rattlebell/contract/advisories';
import type { AdvisoryFields } from '@rattlebell/contract/routes/advisories';

import { toVersionNoticeLine } from '@rattlebell/contract/foreign-text';
import { multilineNoticeRefusedCharacters } from '@rattlebell/contract/package-document';

import type { Block, Fact, OutputReader } from './blocks.ts';

import { formatAffectedRanges } from '../lib/affected-ranges.ts';
import { buildFactTable, buildNote } from './blocks.ts';
import { formatIsoTime } from './format-iso-time.ts';

const listMainFacts = (fields: AdvisoryFields): Fact[] =>
{
  return [
    ['Summary', toVersionNoticeLine(fields.summary)],
    ['Severity', fields.severity],
    ['Affected', formatAffectedRanges(fields.affected)],
  ];
};

const listFieldFacts = (fields: AdvisoryFields): Fact[] =>
{
  return [
    ...listMainFacts(fields),
    ...fields.aliases.map((alias): Fact => ['Alias', toVersionNoticeLine(alias)]),
    ...fields.references.map((reference): Fact => ['Reference', toVersionNoticeLine(reference.url)]),
  ];
};

const buildPublishedFact = (advisory: Advisory, reader: OutputReader): Fact =>
{
  return ['Published', formatIsoTime(advisory.publishedAt, reader)];
};

// No block where nothing of the details is visible.
const listDetailsBlocks = (details: string | null): Block[] =>
{
  const text = (details ?? '').replaceAll(multilineNoticeRefusedCharacters, '').trim();

  return text === '' ? [] : [{ kind: 'section', title: 'Details', body: [{ kind: 'quote', text: text }] }];
};

// What the author writes, which stands before the registry gives the advisory an id.
export const buildAdvisoryFieldBlocks = (fields: AdvisoryFields): Block[] =>
{
  return [buildFactTable(listFieldFacts(fields)), ...listDetailsBlocks(fields.details)];
};

// They stand in the body of the status or the section that names the advisory.
export const buildAdvisoryBlocks = (advisory: Advisory, reader: OutputReader): Block[] =>
{
  const withdrawnBlocks = advisory.withdrawnAt === null
    ? []
    : [
      buildNote([{
        role: 'attention',
        text: `Withdrawn ${formatIsoTime(advisory.withdrawnAt, reader)}, so it reaches no version any more`,
      }]),
    ];
  const facts: Fact[] = [
    ...listFieldFacts(advisory),
    buildPublishedFact(advisory, reader),
    ['Changed', formatIsoTime(advisory.changedAt, reader)],
  ];

  return [...withdrawnBlocks, buildFactTable(facts), ...listDetailsBlocks(advisory.details)];
};

// The outline of an advisory below its id, for a list of several.
export const buildAdvisorySection = (advisory: Advisory, reader: OutputReader): Block =>
{
  const withdrawnFacts: Fact[] = advisory.withdrawnAt === null
    ? []
    : [['Withdrawn', formatIsoTime(advisory.withdrawnAt, reader)]];
  const facts = [...listMainFacts(advisory), buildPublishedFact(advisory, reader), ...withdrawnFacts];

  return { kind: 'section', title: advisory.id, body: [buildFactTable(facts)] };
};
