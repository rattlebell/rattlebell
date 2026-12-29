import type { VersionIdentity } from '@rattlebell/contract/version-identity';
import type { CrateAnswer, DetailedAnswer, OpenGoal } from '@rattlebell/proof-system/proof-system';

import { listFittingEntries } from '@rattlebell/contract/json-text';

import { countOpenGoals, countUnprovedGoals, listNamedGoals } from '../../resolve/answer-text.ts';
import { isEveryPackageAccepted } from '../../resolve/package-answers.ts';

type ProvedPackage = CrateAnswer<DetailedAnswer>;

// Under the names of the --json result, beside the package the goal stands in.
type ProofEntryGoal = VersionIdentity & OpenGoal & {
  state: 'refused';
  cause: 'goals-unproved';
};

// The fields of a cause stand flat, so a text of a stranger among them stands apart from what bell computed. The package
// below that decides an answer stands as dependency, since the entry has a name and a version of its own.
type FlatCause<TCause extends DetailedAnswer['cause']> = TCause extends { kind: 'goals-unproved'; }
  ? { cause: TCause['kind']; }
  : TCause extends { kind: 'dependency-refused' | 'dependency-uncheckable'; }
    ? { cause: TCause['kind']; dependency: VersionIdentity; } & Omit<TCause, 'kind' | keyof VersionIdentity>
  : { cause: TCause['kind']; } & Omit<TCause, 'kind'>;

type PackageEntryOf<TAnswer extends DetailedAnswer> = TAnswer extends unknown
  ? VersionIdentity & { state: TAnswer['state']; } & FlatCause<TAnswer['cause']>
  : never;

// A package without a named open goal, one member per cause.
type ProofEntryPackage = PackageEntryOf<DetailedAnswer>;

export type ProofEntry = ProofEntryGoal | ProofEntryPackage;

export type ProofSummary = {
  isEveryPackageAccepted: boolean;
  openGoalCount: number;
  // Those of openGoalCount that no entry shows, since the proof system names only the first goals of a package.
  unlistedGoalCount: number;
};

// What the goals say of one function, each member with a sentence on what it does and does not tell.
type FunctionAnswerGoalsOpen = {
  state: 'goals-open';
  // Of every other function, listed or not.
  otherGoalCount: number;
  // Whether this function can have more goals than the entries show.
  mayLackGoals: boolean;
  meaning: string;
};

type FunctionAnswerNothingOpen = {
  state: 'nothing-open';
  meaning: string;
};

type OpenFunctionNames = {
  // The functions with a listed open goal, as many as fit an answer.
  openFunctionNames: string[];
  openFunctionCount: number;
};

type FunctionAnswerNoGoal = OpenFunctionNames & {
  state: 'no-goal-of-this-name';
  meaning: string;
};

type FunctionAnswerNotKnown = OpenFunctionNames & {
  state: 'not-known';
  meaning: string;
};

export type FunctionAnswer =
  | FunctionAnswerGoalsOpen
  | FunctionAnswerNothingOpen
  | FunctionAnswerNoGoal
  | FunctionAnswerNotKnown;

export type FunctionSelection = {
  answer: FunctionAnswer;
  entries: ProofEntry[];
};

// An answer leaves out a whole field that does not fit beside its list, and the state stands in the field of the names.
const OPEN_FUNCTION_NAMES_MAX_BYTES = 1500;

const listGoalEntries = (crate: ProvedPackage): ProofEntry[] =>
{
  return listNamedGoals(crate.answer).map((goal) =>
  {
    return { name: crate.name, version: crate.version, state: 'refused', cause: 'goals-unproved', ...goal };
  });
};

// Without a declared return type: FlatCause would need a cast here beside the one of the entry.
const flattenCause = (cause: DetailedAnswer['cause']) =>
{
  if (cause.kind === 'goals-unproved')
  {
    return { cause: cause.kind };
  }

  if (cause.kind === 'dependency-refused' || cause.kind === 'dependency-uncheckable')
  {
    const { kind, name, version, ...fields } = cause;

    return { cause: kind, dependency: { name: name, version: version }, ...fields };
  }

  const { kind, ...fields } = cause;

  return { cause: kind, ...fields };
};

const buildPackageEntry = (crate: ProvedPackage): ProofEntryPackage =>
{
  const entry = {
    name: crate.name,
    version: crate.version,
    state: crate.answer.state,
    ...flattenCause(crate.answer.cause),
  };

  // The compiler reads the state, the kind, and the other fields of a union apart, so it loses which belong together.
  return entry as ProofEntryPackage;
};

// The project stands last in the result of a proof, and first here.
const listProjectFirst = (packages: ProvedPackage[]): ProvedPackage[] =>
{
  return [...packages.slice(-1), ...packages.slice(0, -1)];
};

// In the order the work goes: the open goals, the packages without a proof for another cause, then the accepted ones,
// in each group the project first.
export const listProofEntries = (packages: ProvedPackage[]): ProofEntry[] =>
{
  const ordered = listProjectFirst(packages);
  const goalless = ordered.filter((crate) => listNamedGoals(crate.answer).length === 0);

  return [
    ...ordered.flatMap(listGoalEntries),
    ...goalless.filter((crate) => crate.answer.state !== 'accepted').map(buildPackageEntry),
    ...goalless.filter((crate) => crate.answer.state === 'accepted').map(buildPackageEntry),
  ];
};

export const buildProofSummary = (packages: ProvedPackage[]): ProofSummary =>
{
  const openGoalCount = countOpenGoals(packages);

  return {
    isEveryPackageAccepted: isEveryPackageAccepted(packages),
    openGoalCount: openGoalCount,
    unlistedGoalCount: openGoalCount - packages.flatMap((crate) => listNamedGoals(crate.answer)).length,
  };
};

// Whether the answer names each open goal the package has. One that ended for another cause can hide goals.
const isEachGoalNamed = (crate: ProvedPackage): boolean =>
{
  const namedCount = listNamedGoals(crate.answer).length;

  return crate.answer.state === 'accepted'
    || (namedCount > 0 && namedCount === countUnprovedGoals(crate.answer));
};

const buildOpenFunctionNames = (packages: ProvedPackage[]): OpenFunctionNames =>
{
  const goals = listProjectFirst(packages).flatMap((crate) => listNamedGoals(crate.answer));
  const names = [...new Set(goals.map((goal) => goal.functionName))];

  return {
    openFunctionNames: listFittingEntries(names, OPEN_FUNCTION_NAMES_MAX_BYTES),
    openFunctionCount: names.length,
  };
};

// What a proof of the whole project tells of one function, by the name its goals give it, such as `Point-scale`.
export const selectFunctionEntries = (packages: ProvedPackage[], functionName: string): FunctionSelection =>
{
  const entries = listProofEntries(packages);
  const goalEntries = entries.filter((entry) => 'functionName' in entry && entry.functionName === functionName);
  const hidingNames = new Set(packages.filter((crate) => !isEachGoalNamed(crate)).map((crate) => crate.name));

  if (goalEntries.length > 0)
  {
    return {
      answer: {
        state: 'goals-open',
        otherGoalCount: countOpenGoals(packages) - goalEntries.length,
        mayLackGoals: hidingNames.size > 0,
        meaning: hidingNames.size > 0
          ? 'These goals of the function are open, and it can have more, since bell could not name every open goal of the project.'
          : 'These are all open goals under this name; it says nothing of the goals of other functions but their number.',
      },
      entries: goalEntries,
    };
  }

  if (isEveryPackageAccepted(packages))
  {
    return {
      answer: {
        state: 'nothing-open',
        meaning:
          'No goal of the whole project is open, so none of this function is; it does not tell whether a function of this name exists.',
      },
      entries: [],
    };
  }

  const openFunctionNames = buildOpenFunctionNames(packages);

  if (hidingNames.size > 0)
  {
    return {
      answer: {
        state: 'not-known',
        ...openFunctionNames,
        meaning:
          'No listed goal has this name, but bell could not name every open goal of the project, so the function can still have one.',
      },
      // The packages that hide goals, whose causes come before any other work.
      entries: entries.filter((entry) => !('functionName' in entry) && hidingNames.has(entry.name)),
    };
  }

  return {
    answer: {
      state: 'no-goal-of-this-name',
      ...openFunctionNames,
      meaning:
        'Goals are open, and none has this name; that does not show the function is proved, since the goals may spell its name otherwise.',
    },
    entries: [],
  };
};
