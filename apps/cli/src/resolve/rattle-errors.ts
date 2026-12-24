import type { SourcePlace } from '@rattlebell/contract/platform-checks';

type RattleErrorBase = {
  // The first line, without `error: `.
  message: string;
  // Relative to the package; null where Rattle prints none, or one outside the sources of the package.
  place: SourcePlace | null;
  // The whole error, as Rattle prints it.
  text: string;
};

export type RattleGoal = {
  // As Rattle prints it after the word goal, its line included.
  text: string;
  // Without the function, such as returns.
  name: string;
  statement: string;
  // Its own, else that of its function; null where Rattle prints neither.
  line: number | null;
};

export type RattleErrorGoals = RattleErrorBase & {
  kind: 'goals';
  functionName: string;
  goals: RattleGoal[];
};

export type RattleErrorHole = RattleErrorBase & {
  kind: 'hole';
  neededType: string;
};

// A bug of the compiler, as Rattle calls it, which no change of the package is sure to mend.
export type RattleErrorCompilerFault = RattleErrorBase & { kind: 'compiler-fault'; };

// Every other error.
export type RattleErrorMistake = RattleErrorBase & { kind: 'mistake'; };

export type RattleError = RattleErrorGoals | RattleErrorHole | RattleErrorCompilerFault | RattleErrorMistake;

export type RattleErrors = {
  errors: RattleError[];
  // Rattle prints a bounded number of errors, then the count of all.
  unprintedErrorCount: number;
};

export const parseRattleErrors: (text: string, bazelPackage: string) => RattleErrors = () =>
{
  return { errors: [], unprintedErrorCount: 0 };
};
