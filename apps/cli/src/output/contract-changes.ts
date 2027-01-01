import type { ComparedSides, ContractChangeText } from '@rattlebell/contracts-comparison/comparison-text';
import type {
  ContractChange,
  ContractChangeTier,
  ContractsComparison,
} from '@rattlebell/contracts-comparison/contract-change';

import { toOneLine } from '@rattlebell/contract/foreign-text';
import {
  comparisonLimitTexts,
  contractChangeTierTexts,
  describeComparedCompilers,
  describeContractChange,
  formatComparisonHeadline,
} from '@rattlebell/contracts-comparison/comparison-text';
import { getWorstTier, isWeakeningTier } from '@rattlebell/contracts-comparison/contract-change';

import type { VersionsComparison } from '../resolve/contracts/versions-comparison.ts';
import type { Block, OutputReader, RichText } from './blocks.ts';
import type { FindingGroup } from './finding-blocks.ts';

import { formatCount } from '../lib/format-count.ts';
import { formatSourceMessage, formatSourcePlace } from '../resolve/answer-text.ts';
import { buildAside, buildNote, buildStatus, shouldShowDetail } from './blocks.ts';
import { getFindingsExitStatus, groupFindings, listGroupedFindingBlocks } from './finding-blocks.ts';

export const tierGroups = {
  breaking: { state: 'broken', ...contractChangeTierTexts.breaking },
  weaker: { state: 'broken', ...contractChangeTierTexts.weaker },
  unknown: { state: 'attention', ...contractChangeTierTexts.unknown },
  note: { state: 'done', ...contractChangeTierTexts.note },
  added: { state: 'done', ...contractChangeTierTexts.added },
} as const satisfies Record<ContractChangeTier, FindingGroup>;

// A text is shown whole, since a cut could hide the very place where the two differ.
const listTextLines = (texts: Pick<ContractChangeText, 'before' | 'after'>): string[] =>
{
  return [
    ...(texts.before === null ? [] : [`was: ${formatSourceMessage(texts.before)}`]),
    ...(texts.after === null ? [] : [`now: ${formatSourceMessage(texts.after)}`]),
  ];
};

// Its text is bare, so a line about several packages can name one before it.
export type ChangeLine = {
  text: string;
  details: string[];
};

export const buildChangeLine = (change: ContractChange): ChangeLine =>
{
  const changeText = describeContractChange(change);
  const subjectText = `${change.subject === 'type' ? 'type ' : ''}${change.path}`;
  const causeText = changeText.compilerCause === null ? '' : `, ${changeText.compilerCause}`;

  return { text: toOneLine(`${subjectText}: ${changeText.text}${causeText}`), details: listTextLines(changeText) };
};

const buildSummaryBlock = (comparison: VersionsComparison, sides: ComparedSides): Block =>
{
  const worstTier = getWorstTier(comparison);
  const functionsText = formatCount(comparison.unchangedFunctionCount, 'function', 'functions');
  const typesText = formatCount(comparison.unchangedTypeCount, 'type', 'types');
  const lines: RichText[] = [`Unchanged: ${functionsText}, ${typesText}`];
  const compilersText = describeComparedCompilers(comparison.before.compiler, comparison.after.compiler);

  if (compilersText !== null)
  {
    lines.push(buildAside(compilersText));
  }

  return buildStatus({
    state: worstTier === null ? 'done' : tierGroups[worstTier].state,
    title: formatComparisonHeadline(worstTier, sides),
    lines: lines,
  });
};

export const comparisonLimitsNote: Block = buildNote(
  buildAside(comparisonLimitTexts.proof),
  buildAside(comparisonLimitTexts.coverage),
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
