import type { BarPart } from '../output/blocks.ts';

import { formatNumber } from '../lib/format-number.ts';

const FULL_PERCENT = 100;

const formatShare = (count: number, total: number): string =>
{
  const percent = total === 0 ? 0 : (count / total) * FULL_PERCENT;
  const rounded = Math.round(percent);

  // A rounded share never says none or all where that is not so.
  if (rounded === 0 && count > 0)
  {
    return '<1 %';
  }

  return rounded === FULL_PERCENT && count < total ? '>99 %' : `${rounded} %`;
};

export const sumBarCounts = (parts: BarPart[]): number =>
{
  return parts.reduce((total, part) => total + part.count, 0);
};

// The label, the count, and the share of each part, each column at one width, the numbers at its right edge.
export const formatBarLegend = (parts: BarPart[]): [label: string, count: string, share: string][] =>
{
  const total = sumBarCounts(parts);
  const cells = parts.map((part) =>
  {
    return { label: part.label, count: formatNumber(part.count), share: formatShare(part.count, total) };
  });
  const labelWidth = Math.max(0, ...cells.map((cell) => cell.label.length));
  const countWidth = Math.max(0, ...cells.map((cell) => cell.count.length));
  const shareWidth = Math.max(0, ...cells.map((cell) => cell.share.length));

  return cells.map((cell) =>
  {
    return [cell.label.padEnd(labelWidth), cell.count.padStart(countWidth), cell.share.padStart(shareWidth)];
  });
};
