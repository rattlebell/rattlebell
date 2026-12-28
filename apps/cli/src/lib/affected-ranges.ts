import type { AffectedRange } from '@rattlebell/contract/advisories';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { affectedRangeSchema } from '@rattlebell/contract/advisories';
import { collectResults } from '@rattlebell/contract/errors';

import { buildOptionError } from './option-request.ts';

const RANGE_SEPARATOR = '||';
const EVERY_VERSION_TEXT = '*';

// >=<version>, <<version>, or both in this order; the schema judges what stands behind each sign.
const affectedRangeExpression = /^(?:>=(?<introduced>\S+))?(?:(?:^|\s+)<(?<fixed>\S+))?$/u;

const buildAffectedError = (fault: string): BellError =>
{
  return buildOptionError({
    option: 'affected',
    issueMessage: fault,
    fix:
      'Name the first affected version behind >= and the first fixed one behind <, such as `--affected ">=1.0.0 <1.4.2"`. Leave out the one there is not, write * for every version, and join several ranges by ||.',
  });
};

const parseAffectedRange = (text: string): BellResult<AffectedRange> =>
{
  if (text === '')
  {
    return { success: false, error: buildAffectedError('holds an empty range') };
  }

  if (text === EVERY_VERSION_TEXT)
  {
    return { success: true, value: { introduced: null, fixed: null } };
  }

  const bounds = affectedRangeExpression.exec(text)?.groups;
  const range = affectedRangeSchema.safeParse({
    introduced: bounds?.['introduced'] ?? null,
    fixed: bounds?.['fixed'] ?? null,
  });

  if (bounds === undefined || !range.success)
  {
    return { success: false, error: buildAffectedError(`holds "${text}", which is no range of affected versions`) };
  }

  return { success: true, value: range.data };
};

// The order of the ranges and their overlap are the matter of the route.
export const parseAffectedRanges = (text: string): BellResult<AffectedRange[]> =>
{
  return collectResults(text.split(RANGE_SEPARATOR).map((part) => parseAffectedRange(part.trim())));
};

const formatAffectedRange = (range: AffectedRange): string =>
{
  const bounds = [
    range.introduced === null ? null : `>=${range.introduced}`,
    range.fixed === null ? null : `<${range.fixed}`,
  ].filter((bound) => bound !== null);

  return bounds.length === 0 ? EVERY_VERSION_TEXT : bounds.join(' ');
};

export const formatAffectedRanges = (ranges: AffectedRange[]): string =>
{
  return ranges.map(formatAffectedRange).join(` ${RANGE_SEPARATOR} `);
};
