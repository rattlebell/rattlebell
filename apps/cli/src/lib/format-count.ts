import { formatNumber } from './format-number.ts';

// A count with its noun, the singular for a count of one: 1 package, 2 packages.
export const formatCount = (count: number, singular: string, plural: string): string =>
{
  return `${formatNumber(count)} ${count === 1 ? singular : plural}`;
};
