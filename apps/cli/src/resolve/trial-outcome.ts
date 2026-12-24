import type { ChildProcessEnd } from '@rattlebell/child-process/child-process';

import type { RattleError, RattleErrorMistake } from './rattle-errors.ts';

import { hasEndedByItself } from './bazel-end.ts';
import { parseRattleErrors } from './rattle-errors.ts';

export type OpenGoalUnproved = {
  kind: 'goal';
  function: string;
  // The name an answer in proofs/ bears, such as max-returns.
  name: string;
  statement: string;
  path: string;
  line: number;
};

export type OpenGoalHole = {
  kind: 'hole';
  // The type the hole needs.
  statement: string;
  path: string;
  line: number;
  column: number;
};

export type OpenGoal = OpenGoalUnproved | OpenGoalHole;

type ProveMistake = Pick<RattleErrorMistake, 'message' | 'place'>;

export type ProveResult = {
  goals: OpenGoal[];
  mistakes: ProveMistake[];
  // Rattle prints a bounded number of errors.
  unprintedErrorCount: number;
  // The text of each printed error, in the order of Rattle.
  reports: string[];
};

type ErrorReading = Pick<ProveResult, 'goals' | 'mistakes'>;

// A goal or a hole without a place in the package is no goal the author can open, so it counts as a mistake.
const readRattleError = (error: RattleError): ErrorReading =>
{
  const mistakeReading: ErrorReading = { goals: [], mistakes: [{ message: error.message, place: error.place }] };

  switch (error.kind)
  {
    case 'goals':
    {
      const { place, functionName } = error;

      if (place === null)
      {
        return mistakeReading;
      }

      const goals = error.goals.map((goal): OpenGoalUnproved =>
      {
        return {
          kind: 'goal',
          function: functionName,
          name: `${functionName}-${goal.name}`,
          statement: goal.statement,
          path: place.path,
          line: goal.line ?? place.line,
        };
      });

      return { goals: goals, mistakes: [] };
    }
    case 'hole':
    {
      if (error.place === null)
      {
        return mistakeReading;
      }

      const hole: OpenGoalHole = {
        kind: 'hole',
        statement: error.neededType,
        path: error.place.path,
        line: error.place.line,
        column: error.place.column,
      };

      return { goals: [hole], mistakes: [] };
    }
    case 'mistake':
    case 'compiler-fault':
      return mistakeReading;
  }
};

const hasPassed = (end: ChildProcessEnd): boolean =>
{
  return end.kind === 'exited' && end.exitCode === 0;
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

  if (errors.length === 0 && !hasPassed(params.end))
  {
    return null;
  }

  const readings = errors.map(readRattleError);

  return {
    goals: readings.flatMap((reading) => reading.goals),
    mistakes: readings.flatMap((reading) => reading.mistakes),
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
