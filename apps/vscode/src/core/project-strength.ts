import type { FunctionStrength, StrengthResult } from '@rattlebell/contract/strength-command';

import { removeUnseenCharacters, toOneLine } from '@rattlebell/contract/foreign-text';
import { cutMessage } from '@rattlebell/contract/reported-text';

import type { ProjectProblem } from './project-problem.ts';

import { localPlace } from './project-problem.ts';

const describeFunction = (entry: FunctionStrength): ProjectProblem[] =>
{
  const { verdict, name, markedLoose, place } = entry;

  if (verdict === 'fixed' || (verdict === 'loose' && markedLoose !== null))
  {
    return [];
  }

  const title = toOneLine(name);
  const message = verdict === 'open'
    ? [`The compiler could not decide whether ${title} has a fixed outcome.`, entry.reason]
    : [
      `The contract of ${title} allows both outcomes with ${
        entry.witness.inputs === '' ? 'no inputs' : toOneLine(entry.witness.inputs)
      }.`,
      toOneLine(entry.witness.first),
      toOneLine(entry.witness.second),
    ];

  return [{
    code: verdict === 'loose' ? 'loose-contract' : 'open-contract',
    isError: false,
    message: removeUnseenCharacters(cutMessage(message.join('\n'))),
    place: localPlace(place),
  }];
};

export const describeStrength = (result: StrengthResult): ProjectProblem[] =>
{
  if (result.functions.length === 0)
  {
    return [{
      code: 'no-functions',
      isError: false,
      message: 'The compiler found no public function it could check.',
      place: null,
    }];
  }

  return result.functions.flatMap(describeFunction);
};
