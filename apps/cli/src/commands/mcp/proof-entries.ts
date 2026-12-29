import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { CrateAnswer, DetailedAnswer, OpenGoal } from '@rattlebell/proof-system/proof-system';

import { listFittingEntries } from '@rattlebell/contract/json-text';

import { countUnprovedGoals } from '../../resolve/answer-text.ts';
import { isEveryPackageAccepted } from '../../resolve/package-answers.ts';

type ProvedPackage = CrateAnswer<DetailedAnswer>;

type PackageIdentity = {
  name: PackageName;
  version: Version;
};

type CauseOf<TState extends DetailedAnswer['state']> = Extract<DetailedAnswer, { state: TState; }>['cause'];

type CauseKind = DetailedAnswer['cause']['kind'];

// Under the names of the --json result, beside the package the goal stands in.
type ProofEntryGoal = PackageIdentity & OpenGoal & {
  state: 'refused';
  cause: 'goals-unproved';
};

// A package without an open goal. The fields of its cause stand flat, so a text of a stranger among them stands apart
// from what bell computed.
type ProofEntryPackage = PackageIdentity & {
  state: DetailedAnswer['state'];
  cause: CauseKind;
  // What an accepted proof takes on trust.
  assumed?: CauseOf<'accepted'>['assumed'];
  message?: string;
  place?: OpenGoal['place'] | null;
  // The one below whose answer decides this one.
  dependency?: PackageIdentity;
  timeoutSeconds?: number;
  settings?: string[];
  functionNames?: string[];
};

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

const listGoals = (crate: ProvedPackage): OpenGoal[] =>
{
  return crate.answer.state === 'refused' && crate.answer.cause.kind === 'goals-unproved'
    ? crate.answer.cause.goals
    : [];
};

const listGoalEntries = (crate: ProvedPackage): ProofEntry[] =>
{
  return listGoals(crate).map((goal) =>
  {
    return { name: crate.name, version: crate.version, state: 'refused', cause: 'goals-unproved', ...goal };
  });
};

type CauseFields = Omit<ProofEntryPackage, keyof PackageIdentity | 'state' | 'cause'>;

const buildCauseFields = (cause: DetailedAnswer['cause']): CauseFields =>
{
  switch (cause.kind)
  {
    case 'proved':
      return { assumed: cause.assumed };
    case 'source-rejected':
      return { message: cause.message, place: cause.place };
    case 'no-verdict':
      return { message: cause.message };
    case 'timed-out':
      return { timeoutSeconds: cause.timeoutSeconds };
    case 'setting-unsupported':
      return { settings: cause.settings };
    case 'foreign-call':
      return { functionNames: cause.functionNames };
    case 'dependency-refused':
    case 'dependency-uncheckable':
      return { dependency: { name: cause.name, version: cause.version } };
    case 'goals-unproved':
    case 'not-reached':
      return {};
  }
};

const buildPackageEntry = (crate: ProvedPackage): ProofEntry =>
{
  return {
    name: crate.name,
    version: crate.version,
    state: crate.answer.state,
    cause: crate.answer.cause.kind,
    ...buildCauseFields(crate.answer.cause),
  };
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
  const goalless = ordered.filter((crate) => listGoals(crate).length === 0);

  return [
    ...ordered.flatMap(listGoalEntries),
    ...goalless.filter((crate) => crate.answer.state !== 'accepted').map(buildPackageEntry),
    ...goalless.filter((crate) => crate.answer.state === 'accepted').map(buildPackageEntry),
  ];
};

const countOpenGoals = (packages: ProvedPackage[]): number =>
{
  return packages.reduce((count, crate) => count + countUnprovedGoals(crate.answer), 0);
};

export const buildProofSummary = (packages: ProvedPackage[]): ProofSummary =>
{
  const openGoalCount = countOpenGoals(packages);

  return {
    isEveryPackageAccepted: isEveryPackageAccepted(packages),
    openGoalCount: openGoalCount,
    unlistedGoalCount: openGoalCount - packages.flatMap(listGoals).length,
  };
};

// Whether the answer names each open goal the package has. One that ended for another cause can hide goals.
const isEachGoalNamed = (crate: ProvedPackage): boolean =>
{
  return crate.answer.state === 'accepted'
    || (listGoals(crate).length > 0 && listGoals(crate).length === countUnprovedGoals(crate.answer));
};

const buildOpenFunctionNames = (packages: ProvedPackage[]): OpenFunctionNames =>
{
  const goals = listProjectFirst(packages).flatMap(listGoals);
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
