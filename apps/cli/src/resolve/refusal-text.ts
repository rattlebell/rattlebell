import type { OpenAssumption, PlatformCheckRefusal } from '@rattlebell/contract/platform-checks';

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

// What failed, as the clause that follows the name of the package.
export const formatPlatformCheckRefusal = (refusal: PlatformCheckRefusal): string =>
{
  switch (refusal.kind)
  {
    case 'goal-failed':
      return `refused in the ${refusal.step} step, goal ${refusal.goal} at ${refusal.place.path}:${refusal.place.line}:${refusal.place.column}`;
    case 'dependency-refused':
      return `refused, since its dependency ${
        formatPackageVersionDisplayName(refusal.name, refusal.version)
      } is refused`;
    case 'assumption-open':
      return `refused, since nothing proves ${refusal.assumptions.map(formatOpenAssumption).join(', ')}`;
  }
};
