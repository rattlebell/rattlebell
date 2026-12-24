import type { ChildProcessEnd } from '@rattlebell/child-process/child-process';
import type { SourcePlace } from '@rattlebell/contract/platform-checks';

import type { RattleError, RattleErrorMistake } from './rattle-errors.ts';

import { hasSucceeded } from '@rattlebell/child-process/child-process';

import { hasEndedByItself } from './bazel/end.ts';
import { parseRattleErrors } from './rattle-errors.ts';

type OpenGoalUnproved = {
  kind: 'goal';
  function: string;
  // The name an answer in proofs/ bears, such as max-returns.
  name: string;
  statement: string;
  path: string;
  line: number;
};

type OpenGoalHole = SourcePlace & {
  kind: 'hole';
  // The type the hole needs.
  statement: string;
};

type OpenGoal = OpenGoalUnproved | OpenGoalHole;

type ProveMistake = Pick<RattleErrorMistake, 'message' | 'place'>;

export type ProveResult = {
  goals: OpenGoal[];
  mistakes: ProveMistake[];
  // Rattle prints a bounded number of errors.
  unprintedErrorCount: number;
  // The text of each printed error, in the order of Rattle.
  reports: string[];
};

// None for an error that counts as a mistake. A goal or a hole without a place in the package is no goal the author can
// open, so it is one too.
const toOpenGoals = (error: RattleError): OpenGoal[] =>
{
  const place = error.place;

  if (place === null)
  {
    return [];
  }

  switch (error.kind)
  {
    case 'goals':
      return error.goals.map((goal) =>
      {
        return {
          kind: 'goal',
          function: error.functionName,
          name: `${error.functionName}-${goal.name}`,
          statement: goal.statement,
          path: place.path,
          line: goal.line ?? place.line,
        };
      });
    case 'hole':
      return [{ kind: 'hole', statement: error.neededType, ...place }];
    case 'mistake':
    case 'compiler-fault':
      return [];
  }
};

// What the trial answers. Null where Rattle gave no answer: a trial that was stopped or crashed, and one that failed
// without an error of Rattle.
export const readTrial = (params: {
  // What the trial printed on stderr.
  text: string;
  end: ChildProcessEnd;
  bazelPackage: string;
}): ProveResult | null =>
{
  if (!hasEndedByItself(params.end))
  {
    return null;
  }

  const { errors, unprintedErrorCount } = parseRattleErrors(params.text, params.bazelPackage);

  if (errors.length === 0 && !hasSucceeded(params.end))
  {
    return null;
  }

  const mistakes = errors.filter((error) => toOpenGoals(error).length === 0);

  return {
    goals: errors.flatMap(toOpenGoals),
    mistakes: mistakes.map((error) => ({ message: error.message, place: error.place })),
    unprintedErrorCount: unprintedErrorCount,
    reports: errors.map((error) => error.text),
  };
};

const DEFAULT_TACTIC_ADVICE_LINE = '    to have the default tactic try every goal, put this line in proofs/Lib.antt:';

// Whether Rattle advises the author to set a default tactic, as it does for goals no proof answers and no tactic tried.
export const isDefaultTacticAdvised = (result: ProveResult): boolean =>
{
  return result.reports.some((report) => report.split('\n').includes(DEFAULT_TACTIC_ADVICE_LINE));
};

// 1 for a mistake, whatever goals stand beside it, 2 for open goals and holes, 0 for none.
export const getProveExitStatus = (result: ProveResult): 0 | 1 | 2 =>
{
  if (result.mistakes.length > 0)
  {
    return 1;
  }

  return result.goals.length > 0 ? 2 : 0;
};
