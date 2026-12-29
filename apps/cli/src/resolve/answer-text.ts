import type { ListedCheckAnswer, SourcePlace, UnprovedGoal } from '@rattlebell/contract/checks';
import type {
  BreakingValues,
  CrateAnswer,
  DetailedAnswer,
  KnownFact,
  OpenGoal,
} from '@rattlebell/proof-system/proof-system';

import { removeUnseenCharacters, toOneLine } from '@rattlebell/contract/foreign-text';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import { formatCount } from '../lib/format-count.ts';

type CauseOf<TState extends ListedCheckAnswer['state']> = NonNullable<
  Extract<ListedCheckAnswer, { state: TState; }>['cause']
>;

// The author of the source chose the path.
export const formatSourcePlace = (place: SourcePlace): string =>
{
  return `${toOneLine(place.path)}:${place.line}:${place.column}`;
};

// Each character some terminal starts a line at or goes back in one.
const LINE_BREAK_EXPRESSION = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/gu;

// The lines of a text somebody else wrote, such as what a test printed, each without a character nobody sees.
export const splitForeignLines = (text: string): string[] =>
{
  return removeUnseenCharacters(text).split(LINE_BREAK_EXPRESSION);
};

// A message of the compiler or the prover, which quotes the source. Each further line stands deeper than the line that
// names it, also where that one is indented itself.
export const formatSourceMessage = (message: string): string =>
{
  return splitForeignLines(message).join('\n    ');
};

// What the proof of an accepted package takes on trust; null where it takes nothing, or for another answer.
export const formatTrust = (answer: ListedCheckAnswer): string | null =>
{
  if (answer.state !== 'accepted' || answer.cause === null)
  {
    return null;
  }

  const { functionNames, isComplete } = answer.cause.assumed;

  if (functionNames.length === 0)
  {
    return isComplete
      ? null
      : 'perhaps on trust in contracts of functions of another language, which the proof system does not name';
  }

  return `on trust in the contracts of functions of another language: ${functionNames.join(', ')}${
    isComplete ? '' : ', and perhaps more'
  }`;
};

const formatUnprovedGoal = (goal: UnprovedGoal): string =>
{
  return `${formatSourcePlace(goal.place)} in ${goal.functionName}: ${formatSourceMessage(goal.message)}`;
};

// The goals of the answer without a proof; 0 for an answer of another cause.
export const countUnprovedGoals = (answer: ListedCheckAnswer): number =>
{
  // The registry may answer a count below the goals it lists, which only the schema of a checker refuses.
  return answer.state === 'refused' && answer.cause?.kind === 'goals-unproved'
    ? Math.max(answer.cause.goalCount, answer.cause.goals.length)
    : 0;
};

export const countOpenGoals = (packages: CrateAnswer[]): number =>
{
  return packages.reduce((count, crate) => count + countUnprovedGoals(crate.answer), 0);
};

// The goals without a proof that the answer names, which can be fewer than countUnprovedGoals counts.
export const listNamedGoals = (answer: ListedCheckAnswer | DetailedAnswer): OpenGoal[] =>
{
  return answer.state === 'refused' && answer.cause?.kind === 'goals-unproved' ? answer.cause.goals : [];
};

const formatBreakingValues = (brokenBy: BreakingValues): string =>
{
  const valueTexts = brokenBy.values.map((entry) => `${toOneLine(entry.name)} = ${toOneLine(entry.value)}`);
  const caveatText = brokenBy.caveat === null ? '' : ` (${toOneLine(brokenBy.caveat)})`;

  return `fails at ${valueTexts.join(', ')}${caveatText}`;
};

// The short form shows the names alone, since a formula cut to fit reads as another formula.
const listFactTexts = (facts: KnownFact[], isVerbose: boolean): string[] =>
{
  if (isVerbose)
  {
    // The text of a fact keeps its line breaks: joined onto one line, a comment in it would swallow the rest.
    return facts.map((fact) => `known: ${toOneLine(fact.name)} : ${formatSourceMessage(fact.text)}`);
  }

  const names = new Set(facts.map((fact) => toOneLine(fact.name)));

  return names.size === 0 ? [] : [`known: ${[...names].join(', ')}`];
};

// What breaks the goal, then what is known at it.
const listGoalDetails = (goal: OpenGoal, isVerbose: boolean): string[] =>
{
  const valueTexts = goal.brokenBy === undefined || goal.brokenBy === null ? [] : [formatBreakingValues(goal.brokenBy)];

  return [...valueTexts, ...listFactTexts(goal.facts ?? [], isVerbose)];
};

export type GoalLine = {
  text: string;
  // What is known of the goal, each to stand one step deeper than the text.
  details: string[];
};

// Each goal of the answer without a proof, and at the end how many goals it does not list.
const listGoalLines = (
  answer: ListedCheckAnswer | DetailedAnswer,
  listDetails: (goal: OpenGoal) => string[],
): GoalLine[] =>
{
  const goals = listNamedGoals(answer);
  const goalLines = goals.map((goal): GoalLine => ({ text: formatUnprovedGoal(goal), details: listDetails(goal) }));
  const unlistedCount = countUnprovedGoals(answer) - goals.length;

  return unlistedCount > 0
    ? [...goalLines, { text: `and ${formatCount(unlistedCount, 'more goal', 'more goals')} not listed`, details: [] }]
    : goalLines;
};

const formatRefusedCause = (cause: CauseOf<'refused'>, goalCount: number): string =>
{
  switch (cause.kind)
  {
    case 'goals-unproved':
      return `refused, with ${formatCount(goalCount, 'unproved goal', 'unproved goals')}`;
    case 'source-rejected':
    {
      const placeText = cause.place === null ? '' : ` at ${formatSourcePlace(cause.place)}`;

      return `refused, since the compiler rejects its source${placeText}: ${formatSourceMessage(cause.message)}`;
    }
    case 'dependency-refused':
      return `refused, since its dependency ${formatPackageVersionDisplayName(cause.name, cause.version)} is refused`;
  }
};

const formatUndecidedCause = (cause: CauseOf<'undecided'>): string =>
{
  switch (cause.kind)
  {
    case 'timed-out':
      return `undecided, since the timeout of ${
        formatCount(cause.timeoutSeconds, 'second', 'seconds')
      } stopped the proof`;
    case 'no-verdict':
      return `undecided, since the proof system ended without a verdict: ${formatSourceMessage(cause.message)}`;
    case 'not-reached':
      return 'undecided, since the run ended at another package of the project before it decided this one';
  }
};

const formatUncheckableCause = (cause: CauseOf<'uncheckable'>): string =>
{
  switch (cause.kind)
  {
    case 'setting-unsupported':
      return `uncheckable, since it uses what the proof system does not check: ${cause.settings.join(', ')}`;
    case 'foreign-call':
    {
      const nameText = cause.functionNames.length === 0 ? '' : `: ${cause.functionNames.join(', ')}`;

      return `uncheckable, since it calls functions of another language${nameText}`;
    }
    case 'dependency-uncheckable':
      return `uncheckable, since its dependency ${
        formatPackageVersionDisplayName(cause.name, cause.version)
      } is uncheckable`;
  }
};

const formatAnswerClause = (answer: ListedCheckAnswer): string =>
{
  if (answer.cause === null)
  {
    return `${answer.state}, for a cause this bell cannot show`;
  }

  switch (answer.state)
  {
    case 'accepted':
    {
      const trust = formatTrust(answer);

      return trust === null ? 'accepted' : `accepted, ${trust}`;
    }
    case 'refused':
      return formatRefusedCause(answer.cause, countUnprovedGoals(answer));
    case 'undecided':
      return formatUndecidedCause(answer.cause);
    case 'uncheckable':
      return formatUncheckableCause(answer.cause);
  }
};

export type AnswerDescription = {
  // Follows the name of the package.
  clause: string;
  // The unproved goals, to stand below the clause, and at the end how many more there are.
  goalLines: GoalLine[];
};

export const describeCheckAnswer = (answer: ListedCheckAnswer): AnswerDescription =>
{
  return {
    clause: formatAnswerClause(answer),
    goalLines: listGoalLines(answer, () => []),
  };
};

// The clause for the author of the proofs, to whom an unproved goal is work that is open.
export const formatProofAnswerClause = (answer: DetailedAnswer): string =>
{
  const goalCount = countUnprovedGoals(answer);

  return goalCount === 0 ? formatAnswerClause(answer) : formatCount(goalCount, 'open goal', 'open goals');
};

// The same description for that author, with what helps to close each goal.
export const describeProofAnswer = (answer: DetailedAnswer, isVerbose: boolean): AnswerDescription =>
{
  return {
    clause: formatProofAnswerClause(answer),
    goalLines: listGoalLines(answer, (goal) => listGoalDetails(goal, isVerbose)),
  };
};

// The answer as the clause that follows the name of the package, for a check on this machine and one of the platform.
// Unproved goals follow it, each on a line of its own.
export const formatCheckAnswer = (answer: ListedCheckAnswer): string =>
{
  const description = describeCheckAnswer(answer);

  return description.goalLines.length === 0
    ? description.clause
    : [`${description.clause}:`, ...description.goalLines.map((line) => `  ${line.text}`)].join('\n');
};
