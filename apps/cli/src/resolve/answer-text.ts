import type { ListedCheckAnswer, SourcePlace, UnprovedGoal } from '@rattlebell/contract/checks';
import type { BreakingValues, DetailedAnswer, KnownFact, OpenGoal } from '@rattlebell/proof-system/proof-system';

import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import { formatCount } from '../lib/format-count.ts';
import { removeUnseenCharacters, toOneLine } from './foreign-text.ts';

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

// A message of the compiler or the prover, which quotes the source. Each further line stands deeper than the line that
// names it, also where that one is indented itself.
export const formatSourceMessage = (message: string): string =>
{
  return removeUnseenCharacters(message).replaceAll(LINE_BREAK_EXPRESSION, '\n    ');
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

const formatBreakingValues = (brokenBy: BreakingValues): string =>
{
  const valueTexts = brokenBy.values.map((entry) => `${toOneLine(entry.name)} = ${toOneLine(entry.value)}`);
  const caveatText = brokenBy.caveat === null ? '' : ` (${toOneLine(brokenBy.caveat)})`;

  return `fails at ${valueTexts.join(', ')}${caveatText}`;
};

// The names alone hold no formula, since one cut in the middle reads as another formula.
const listFactTexts = (facts: KnownFact[], isVerbose: boolean): string[] =>
{
  if (isVerbose)
  {
    return facts.map((fact) => `known: ${toOneLine(fact.name)} : ${toOneLine(fact.text)}`);
  }

  const names = new Set(facts.map((fact) => toOneLine(fact.name)));

  return names.size === 0 ? [] : [`known: ${[...names].join(', ')}`];
};

// What breaks the goal, then what is known at it, each line deeper than the goal.
const listGoalDetailTexts = (goal: OpenGoal, isVerbose: boolean): string[] =>
{
  const valueTexts = goal.brokenBy === undefined || goal.brokenBy === null ? [] : [formatBreakingValues(goal.brokenBy)];

  return [...valueTexts, ...listFactTexts(goal.facts ?? [], isVerbose)].map((text) => `  ${text}`);
};

// The lines of each goal of the answer without a proof, and at the end how many goals it does not list.
const listGoalTexts = (
  answer: ListedCheckAnswer | DetailedAnswer,
  formatGoalLines: (goal: OpenGoal) => string[],
): string[] =>
{
  if (answer.state !== 'refused' || answer.cause?.kind !== 'goals-unproved')
  {
    return [];
  }

  const goals: OpenGoal[] = answer.cause.goals;
  const goalTexts = goals.flatMap(formatGoalLines);
  const unlistedCount = countUnprovedGoals(answer) - goals.length;

  return unlistedCount > 0
    ? [...goalTexts, `and ${formatCount(unlistedCount, 'more goal', 'more goals')} not listed`]
    : goalTexts;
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
  // The unproved goals, each to stand on a line of its own below the clause, and behind each what is known of it.
  goalTexts: string[];
};

export const describeCheckAnswer = (answer: ListedCheckAnswer): AnswerDescription =>
{
  return {
    clause: formatAnswerClause(answer),
    goalTexts: listGoalTexts(answer, (goal) => [formatUnprovedGoal(goal)]),
  };
};

// The same for the author of the proofs, to whom an unproved goal is work that is open, with what helps to close it.
export const describeProofAnswer = (answer: DetailedAnswer, isVerbose: boolean): AnswerDescription =>
{
  const goalCount = countUnprovedGoals(answer);

  if (goalCount === 0)
  {
    return describeCheckAnswer(answer);
  }

  return {
    clause: formatCount(goalCount, 'open goal', 'open goals'),
    goalTexts: listGoalTexts(answer, (goal) => [formatUnprovedGoal(goal), ...listGoalDetailTexts(goal, isVerbose)]),
  };
};

export const formatAnswerDescription = (description: AnswerDescription): string =>
{
  return description.goalTexts.length === 0
    ? description.clause
    : [`${description.clause}:`, ...description.goalTexts.map((text) => `  ${text}`)].join('\n');
};

// The answer as the clause that follows the name of the package, for a check on this machine and one of the platform.
// Unproved goals follow it, each on a line of its own.
export const formatCheckAnswer = (answer: ListedCheckAnswer): string =>
{
  return formatAnswerDescription(describeCheckAnswer(answer));
};
