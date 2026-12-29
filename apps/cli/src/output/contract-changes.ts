import type { CompilerIdentity } from '@rattlebell/contract/compilers';

import { formatCompilerText, isSameCompiler } from '@rattlebell/contract/compilers';
import { toOneLine } from '@rattlebell/contract/foreign-text';

import type {
  ChangedPart,
  ContractChange,
  ContractChangeTier,
  ContractsComparison,
  FunctionPartKind,
  PromiseName,
  PromiseStep,
  TypePartKind,
} from '../resolve/contracts/contract-change.ts';
import type { Block, DetailedLine, OutputReader, RichText } from './blocks.ts';
import type { FindingGroup } from './finding-blocks.ts';

import { formatCount } from '../lib/format-count.ts';
import { formatSourceMessage } from '../resolve/answer-text.ts';
import { buildAside, buildNote, buildStatus, shouldShowDetail } from './blocks.ts';
import { getFindingsExitStatus, groupFindings, listGroupedFindingBlocks } from './finding-blocks.ts';

const tierGroups: Record<ContractChangeTier, FindingGroup> = {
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
};

const partTexts: Record<FunctionPartKind | TypePartKind, string> = {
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

const formatPart = (part: ChangedPart<FunctionPartKind | TypePartKind>): string =>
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

const describeAddition = (change: ContractChange): string =>
{
  // A function that is new, and no gain for sure, is one of a trait the earlier version has too.
  return change.subject === 'function' && change.tier === 'unknown'
    ? 'new in its trait, so whoever implements the trait may have to write it'
    : 'new';
};

const describeChange = (change: ContractChange): { text: string; details: string[]; } =>
{
  const { detail } = change;

  switch (detail.kind)
  {
    case 'added':
      return { text: describeAddition(change), details: [] };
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

const buildChangeLine = (change: ContractChange): DetailedLine =>
{
  const { text, details } = describeChange(change);
  const subjectText = `${change.subject === 'type' ? 'type ' : ''}${toOneLine(change.path)}`;
  const causeText = change.canStemFromCompilers ? ', perhaps because another compiler read it' : '';

  return { text: `${subjectText}: ${text}${causeText}`, details: details };
};

type ComparedSide = {
  // As a sentence names it, such as `@acme/http 1.1.0` or `The project`.
  text: string;
  compiler: CompilerIdentity;
};

type ComparedSides = {
  before: ComparedSide;
  after: ComparedSide;
};

const formatHeadline = (worstTier: ContractChangeTier | null, sides: ComparedSides): string =>
{
  const beforeText = sides.before.text;
  const afterText = sides.after.text;

  switch (worstTier)
  {
    case 'breaking':
      return `${afterText} breaks callers of ${beforeText}`;
    case 'weaker':
      return `${afterText} promises less than ${beforeText}, or asks for more`;
    case 'unknown':
      return `${afterText} changes contracts of ${beforeText}, and their texts do not tell what a caller loses`;
    case 'note':
    case 'added':
      return `${afterText} weakens no contract of ${beforeText}`;
    case null:
      return `${afterText} changes no contract of ${beforeText}`;
  }
};

const buildSummaryBlock = (comparison: ContractsComparison, sides: ComparedSides): Block =>
{
  // The changes stand by tier, the worst first.
  const worstTier = comparison.changes[0]?.tier ?? null;
  const functionsText = formatCount(comparison.unchangedFunctionCount, 'function', 'functions');
  const typesText = formatCount(comparison.unchangedTypeCount, 'type', 'types');
  const lines: RichText[] = [`Unchanged: ${functionsText}, ${typesText}`];

  if (!isSameCompiler(sides.before.compiler, sides.after.compiler))
  {
    const beforeText = formatCompilerText(sides.before.compiler);

    lines.push(buildAside(`Read by ${beforeText} before, and by ${formatCompilerText(sides.after.compiler)} now`));
  }

  return buildStatus({
    state: worstTier === null ? 'done' : tierGroups[worstTier].state,
    title: formatHeadline(worstTier, sides),
    lines: lines,
  });
};

// What changed for a caller, what it can no longer rely on first, and then what the comparison cannot tell.
export const listContractChangeBlocks = (params: {
  comparison: ContractsComparison;
  sides: ComparedSides;
  reader: OutputReader;
}): Block[] =>
{
  const isHidden = (group: FindingGroup): boolean => group.state === 'done' && !shouldShowDetail(params.reader);
  const groupedChanges = groupFindings({
    groups: tierGroups,
    items: params.comparison.changes,
    getGroupName: (change) => change.tier,
  });

  return [
    ...listGroupedFindingBlocks({
      groupedFindings: groupedChanges.map(({ group, items }) =>
      {
        return { group: isHidden(group) ? { ...group, note: '`--verbose` lists them' } : group, items: items };
      }),
      formatItemCount: (count) => formatCount(count, 'change', 'changes'),
      buildLines: (change) => isHidden(tierGroups[change.tier]) ? [] : [buildChangeLine(change)],
    }),
    buildSummaryBlock(params.comparison, params.sides),
    buildNote(
      buildAside('This compares texts and proves nothing: whether a new clause implies the old one stays unknown'),
      buildAside('Not compared: constants, statics, type aliases, traits, macros, and the definitions a clause names'),
    ),
  ];
};

// 2 says that a caller can rely on less, 3 that nothing tells whether it can.
export const getContractChangesExitStatus = (comparison: ContractsComparison): 0 | 2 | 3 =>
{
  return getFindingsExitStatus(comparison.changes.map((change) => tierGroups[change.tier].state));
};
