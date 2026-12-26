import type { CheckCommandRefusal } from '@rattlebell/contract/command-json';
import type { FailedGoal, OpenAssumption } from '@rattlebell/contract/platform-checks';

import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import { formatSourcePlace, indentFurtherLines } from './answer-text.ts';

const openAssumptionKindTexts = {
  'extern-item': 'an extern "Rattle" declaration',
  'foreign': 'a foreign function',
  'unproved-module': 'left out of the theorem of its crate',
} as const satisfies Record<OpenAssumption['kind'], string>;

const formatOpenAssumption = (assumption: OpenAssumption): string =>
{
  return `${assumption.name} (${openAssumptionKindTexts[assumption.kind]})`;
};

export const formatFailedGoal = (goal: FailedGoal): string =>
{
  return `goal ${indentFurtherLines(goal.goal)} at ${formatSourcePlace(goal.place)}`;
};

// What failed, as the clause that follows the name of the package.
export const formatCheckRefusal = (refusal: CheckCommandRefusal): string =>
{
  switch (refusal.kind)
  {
    case 'goal-failed':
      return `refused in the ${refusal.step} step, ${formatFailedGoal(refusal)}`;
    case 'dependency-refused':
      return `refused, since its dependency ${
        formatPackageVersionDisplayName(refusal.name, refusal.version)
      } is refused`;
    case 'assumption-open':
      return `refused, since nothing proves ${refusal.assumptions.map(formatOpenAssumption).join(', ')}`;
    case 'source-rejected':
      return `refused, since Rattle rejects its source: ${refusal.message} at ${formatSourcePlace(refusal.place)}`;
  }
};
