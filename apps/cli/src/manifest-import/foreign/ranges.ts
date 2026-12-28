import type { Range } from '@rattlebell/contract/versions';

import { anyVersionRange, rangeSchema } from '@rattlebell/contract/versions';

// Each function answers the range of node-semver that takes the versions the requirement of the other tool takes, or null
// where bell cannot read the requirement.

const REQUIREMENT_MAX_LENGTH = 256;

const cargoComparatorExpression =
  /^(\^|~|>=|<=|>|<|=)?\s*([0-9]+(?:\.(?:[*xX](?:\.[*xX])?|[0-9]+(?:\.(?:[*xX]|[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?))?))?)$/u;
const cargoWildcardExpression = /\.[*xX]/u;
const minimumVersionExpression = /^[0-9]+(?:\.[0-9]+){0,2}(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;
const rattleryOperatorGapExpression = /(\^|~|>=|<=|>|<|=)\s+/gu;
const rattleryTermExpression = /^(\^|~|>=|<=|>|<|=)([0-9]+)(?:\.([0-9]+))?(?:\.([0-9]+))?(-[0-9A-Za-z.-]+)?$/u;

const parseRange = (text: string): Range | null =>
{
  const range = rangeSchema.safeParse(text);

  return range.success ? range.data : null;
};

const joinComparators = (comparators: (string | null)[]): Range | null =>
{
  return comparators.includes(null) ? null : parseRange(comparators.join(' '));
};

const toCargoComparator = (text: string): string | null =>
{
  const [, operator, version] = cargoComparatorExpression.exec(text.trim()) ?? [];

  if (version === undefined)
  {
    return null;
  }

  if (operator !== undefined)
  {
    return `${operator}${version}`;
  }

  return cargoWildcardExpression.test(version) ? version : `^${version}`;
};

export const cargoRequirementToRange = (requirement: string): Range | null =>
{
  if (requirement.length > REQUIREMENT_MAX_LENGTH)
  {
    return null;
  }

  return requirement.trim() === '*'
    ? anyVersionRange
    : joinComparators(requirement.split(',').map(toCargoComparator));
};

// The oldest version a build may take, as a bazel_dep and a rattlery.json state it.
export const minimumVersionToRange = (version: string): Range | null =>
{
  return version.length <= REQUIREMENT_MAX_LENGTH && minimumVersionExpression.test(version)
    ? parseRange(`^${version}`)
    : null;
};

// cargo-rattle compares the first two numbers alone below 1.0.0, so 0.0.3 takes 0.0.4, which a caret range refuses.
export const cargoRattleVersionToRange = (version: string): Range | null =>
{
  const range = minimumVersionToRange(version);

  return range !== null && version.startsWith('0.0.') ? parseRange(`~${version}`) : range;
};

const toRattleryComparator = (text: string): string | null =>
{
  const [, operator, major, minor, patch, prerelease = ''] = rattleryTermExpression.exec(text) ?? [];

  if (operator === undefined || major === undefined)
  {
    return null;
  }

  // Rattlery fills a partial version with zeros behind these, where node-semver takes >1.2 for >=1.3.0.
  return operator.startsWith('<') || operator.startsWith('>')
    ? `${operator}${major}.${minor ?? '0'}.${patch ?? '0'}${prerelease}`
    : text;
};

export const rattleryRequirementToRange = (requirement: string): Range | null =>
{
  if (requirement.length > REQUIREMENT_MAX_LENGTH)
  {
    return null;
  }

  const terms = requirement
    .replaceAll(',', ' ')
    .replaceAll(rattleryOperatorGapExpression, '$1')
    .split(/\s+/u)
    .filter((term) => term !== '');

  return joinComparators(terms.map(toRattleryComparator));
};
