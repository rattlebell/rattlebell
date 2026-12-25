import type { CheckCommandRefusal } from '@rattlebell/contract/command-json';
import type { FailedGoal, OpenAssumption, SourcePlace } from '@rattlebell/contract/platform-checks';

import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

const openAssumptionKindTexts = {
  'extern-item': 'an extern "Rattle" declaration',
  'foreign': 'a foreign function',
  'unproved-module': 'left out of the theorem of its crate',
} as const satisfies Record<OpenAssumption['kind'], string>;

const formatOpenAssumption = (assumption: OpenAssumption): string =>
{
  return `${assumption.name} (${openAssumptionKindTexts[assumption.kind]})`;
};

export const formatSourcePlace = (place: SourcePlace): string =>
{
  return `${place.path}:${place.line}:${place.column}`;
};

// Each further line of the goal stands deeper than the line that names it, also where that one is indented itself.
export const formatFailedGoal = (goal: FailedGoal): string =>
{
  return `goal ${goal.goal.replaceAll('\n', '\n    ')} at ${formatSourcePlace(goal.place)}`;
};

// What failed, as the words that follow the one that says the package is refused.
const formatRefusalReason = (refusal: CheckCommandRefusal): string =>
{
  switch (refusal.kind)
  {
    case 'goal-failed':
      return ` in the ${refusal.step} step, ${formatFailedGoal(refusal)}`;
    case 'dependency-refused':
      return `, since its dependency ${formatPackageVersionDisplayName(refusal.name, refusal.version)} is refused`;
    case 'assumption-open':
      return `, since nothing proves ${refusal.assumptions.map(formatOpenAssumption).join(', ')}`;
    case 'source-rejected':
      return `, since Rattle rejects its source: ${refusal.message} at ${formatSourcePlace(refusal.place)}`;
  }
};

// What failed, as the clause that follows the name of the package.
export const formatCheckRefusal = (refusal: CheckCommandRefusal): string =>
{
  return `refused${formatRefusalReason(refusal)}`;
};

// The same of a direct check, which refuses for this machine alone.
export const formatLocalCheckRefusal = (refusal: CheckCommandRefusal): string =>
{
  return `refused by the local check${formatRefusalReason(refusal)}`;
};
