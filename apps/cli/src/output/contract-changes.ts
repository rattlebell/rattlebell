import type {
  ChangedPart,
  ContractChange,
  ContractChangeTier,
  ContractsComparison,
  PartKind,
  PromiseName,
  PromiseStep,
} from '@rattlebell/contracts-comparison/contract-change';

import { formatCompilerText, isSameCompiler } from '@rattlebell/contract/compilers';
import { toOneLine } from '@rattlebell/contract/foreign-text';
import { isWeakeningTier } from '@rattlebell/contracts-comparison/contract-change';

import type { VersionsComparison } from '../resolve/contracts/versions-comparison.ts';
import type { Block, DetailedLine, OutputReader, RichText } from './blocks.ts';
import type { FindingGroup } from './finding-blocks.ts';

import { formatCount } from '../lib/format-count.ts';
import { formatSourceMessage, formatSourcePlace } from '../resolve/answer-text.ts';
import { buildAside, buildNote, buildStatus, shouldShowDetail } from './blocks.ts';
import { getFindingsExitStatus, groupFindings, listGroupedFindingBlocks } from './finding-blocks.ts';

export const tierGroups = {
  breaking: {
    state: 'broken',
    title: 'Breaks callers',
    note: 'What only moved to another path shows as gone, and as new at that path',
  },
  weaker: { state: 'broken', title: 'Promises less, or asks for more', note: null },
  unknown: {
    state: 'attention',
    title: 'Unknown',
    note: 'The texts differ, and nothing proves that a caller, or whoever implements a trait, keeps what it had',
  },
  note: { state: 'done', title: 'Promises as much, or asks for less', note: null },
  added: { state: 'done', title: 'New, or promises more', note: null },
} as const satisfies Record<ContractChangeTier, FindingGroup>;

const partTexts: Record<PartKind, string> = {
  'signature': 'signature',
  'bound': 'bound',
  'clause': 'clause',
  'form': 'form',
  'generics': 'parameters',
  'model': 'model',
  'private-fields': 'private fields',
  'field': 'field',
  'variant': 'variant',
  'invariant': 'invariant',
};

const promiseTexts: Record<PromiseName, string> = {
  termination: 'promise on ending and panicking',
  io: 'IO it may do',
  body: 'ground of its contract',
};

const promiseStepTexts: Record<PromiseStep<PromiseName>, string> = {
  'unpromised': 'no promise to end or not to panic',
  'panic-free': 'never panics, and may not end',
  'total': 'always ends and never panics',
  'unconfined': 'any IO',
  'confined': 'only the IO its clauses state',
  'no-io': 'no system call',
  'assumed': 'taken on trust, since its body is of another language',
  'checked': 'a proof has to show it',
};

const formatPart = (part: ChangedPart<PartKind>): string =>
{
  return part.name === null ? partTexts[part.kind] : `${partTexts[part.kind]} ${toOneLine(part.name)}`;
};

// A text is shown whole, since a cut could hide the very place where the two differ.
const listTextLines = (texts: { before: string | null; after: string | null; }): string[] =>
{
  return [
    ...(texts.before === null ? [] : [`was: ${formatSourceMessage(texts.before)}`]),
    ...(texts.after === null ? [] : [`now: ${formatSourceMessage(texts.after)}`]),
  ];
};

const describeChange = (change: ContractChange): { text: string; details: string[]; } =>
{
  const { detail } = change;

  switch (detail.kind)
  {
    case 'added':
      return {
        text: 'isInKnownTrait' in detail && detail.isInKnownTrait
          ? 'new in its trait, so whoever implements the trait may have to write it'
          : 'new',
        details: [],
      };
    case 'removed':
      return { text: change.subject === 'function' ? 'gone' : 'no signature names it any more', details: [] };
    case 'generics-renamed':
    {
      const renameTexts = detail.renames.map((rename) => `${toOneLine(rename.before)} to ${toOneLine(rename.after)}`);

      return {
        text: `renames its parameters, ${renameTexts.join(', ')}`,
        details: detail.pathBefore === change.path ? [] : [`was: ${toOneLine(detail.pathBefore)}`],
      };
    }
    case 'part-added':
      return {
        text: `new ${formatPart(detail.part)}`,
        details: listTextLines({ before: null, after: detail.after }),
      };
    case 'part-removed':
      return {
        text: `${formatPart(detail.part)} gone`,
        details: listTextLines({ before: detail.before, after: null }),
      };
    case 'part-changed':
    {
      const partText = formatPart(detail.part);

      return {
        text: detail.reading === 'written'
          ? `${partText} changed`
          : `${partText} reads the same, and stands for something else`,
        details: listTextLines(detail),
      };
    }
    case 'promise-changed':
      return {
        text: `${promiseTexts[detail.promise]} changed`,
        details: listTextLines({
          before: promiseStepTexts[detail.before],
          after: promiseStepTexts[detail.after],
        }),
      };
    case 'contract-unread':
      return { text: 'part of its contract could not be read, so its clauses are not compared', details: [] };
  }
};

// Its text is bare, so a line about several packages can name one before it.
export type ChangeLine = DetailedLine & {
  text: string;
};

export const buildChangeLine = (change: ContractChange): ChangeLine =>
{
  const { text, details } = describeChange(change);
  const subjectText = `${change.subject === 'type' ? 'type ' : ''}${toOneLine(change.path)}`;
  const causeText = change.canStemFromCompilers ? ', perhaps because another compiler read it' : '';

  return { text: `${subjectText}: ${text}${causeText}`, details: details };
};

// The two versions as a sentence names them, such as `@acme/http 1.1.0` or `The project`.
type ComparedSides = {
  before: string;
  after: string;
};

const formatHeadline = (worstTier: ContractChangeTier | null, sides: ComparedSides): string =>
{
  switch (worstTier)
  {
    case 'breaking':
      return `${sides.after} breaks callers of ${sides.before}`;
    case 'weaker':
      return `${sides.after} promises less than ${sides.before}, or asks for more`;
    case 'unknown':
      return `${sides.after} changes contracts of ${sides.before}, and their texts do not tell what a caller loses`;
    case 'note':
    case 'added':
      return `${sides.after} weakens no contract of ${sides.before}`;
    case null:
      return `${sides.after} changes no contract of ${sides.before}`;
  }
};

const buildSummaryBlock = (comparison: VersionsComparison, sides: ComparedSides): Block =>
{
  // The changes stand by tier, the worst first.
  const worstTier = comparison.changes[0]?.tier ?? null;
  const functionsText = formatCount(comparison.unchangedFunctionCount, 'function', 'functions');
  const typesText = formatCount(comparison.unchangedTypeCount, 'type', 'types');
  const lines: RichText[] = [`Unchanged: ${functionsText}, ${typesText}`];

  if (!isSameCompiler(comparison.before.compiler, comparison.after.compiler))
  {
    const beforeText = formatCompilerText(comparison.before.compiler);

    lines.push(buildAside(`Read by ${beforeText} before, and by ${formatCompilerText(comparison.after.compiler)} now`));
  }

  return buildStatus({
    state: worstTier === null ? 'done' : tierGroups[worstTier].state,
    title: formatHeadline(worstTier, sides),
    lines: lines,
  });
};

export const comparisonLimitsNote: Block = buildNote(
  buildAside('This compares texts and proves nothing: whether a new clause implies the old one stays unknown'),
  buildAside(
    'Not compared: constants, statics, type aliases, traits, macros, what another crate declares, and the definitions a clause names',
  ),
);

// What changed for a caller, what it can no longer rely on first, and then what the comparison cannot tell.
export const listContractChangeBlocks = (params: {
  comparison: VersionsComparison;
  sides: ComparedSides;
  reader: OutputReader;
}): Block[] =>
{
  const isHidden = (change: ContractChange): boolean =>
  {
    return !isWeakeningTier(change.tier) && !shouldShowDetail(params.reader);
  };

  const groupedChanges = groupFindings({
    groups: tierGroups,
    items: params.comparison.changes,
    getGroupName: (change) => change.tier,
  });

  return [
    ...listGroupedFindingBlocks({
      groupedFindings: groupedChanges.map(({ group, items }) =>
      {
        return { group: items.some(isHidden) ? { ...group, note: '`--verbose` lists them' } : group, items: items };
      }),
      formatItemCount: (changes) => formatCount(changes.length, 'change', 'changes'),
      buildLines: (change) =>
      {
        if (isHidden(change))
        {
          return [];
        }

        const line = buildChangeLine(change);

        // Only a declaration in the current project gives a location the reader can open here.
        return params.comparison.after.origin === 'project-build' && change.afterPlace !== null
          ? [{ ...line, text: `${formatSourcePlace(change.afterPlace)} ${line.text}` }]
          : [line];
      },
    }),
    buildSummaryBlock(params.comparison, params.sides),
    comparisonLimitsNote,
  ];
};

// 2 says that a caller can rely on less, 3 that nothing tells whether it can.
export const getContractChangesExitStatus = (comparison: ContractsComparison): 0 | 2 | 3 =>
{
  return getFindingsExitStatus(comparison.changes.map((change) => tierGroups[change.tier].state));
};
