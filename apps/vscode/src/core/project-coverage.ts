import type { DocsCoverage } from '@rattlebell/contract/coverage-command';

import { describeContractGap } from '@rattlebell/contract/coverage-command';
import { removeUnseenCharacters } from '@rattlebell/contract/foreign-text';
import { cutMessage } from '@rattlebell/contract/reported-text';

import type { ProjectProblem } from './project-problem.ts';

import { localPlace } from './project-problem.ts';

export const describeCoverage = (result: DocsCoverage): ProjectProblem[] =>
{
  if (result.coverage.total === 0)
  {
    return [{
      code: 'no-public-functions',
      message: 'The compiler found no public functions to check for contracts.',
      isError: false,
      place: null,
    }];
  }

  return result.gaps.map((gap) =>
  {
    const { ruleId, message } = describeContractGap(gap);

    return {
      code: ruleId,
      message: removeUnseenCharacters(cutMessage(message)),
      isError: false,
      place: localPlace(gap.place),
    };
  });
};
