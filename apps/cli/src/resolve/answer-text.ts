import type { ListedCheckAnswer, SourcePlace, UnprovedGoal } from '@rattlebell/contract/checks';

import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import { formatCount } from '../lib/format-count.ts';

type CauseOf<TState extends ListedCheckAnswer['state']> = NonNullable<
  Extract<ListedCheckAnswer, { state: TState; }>['cause']
>;

export const formatSourcePlace = (place: SourcePlace): string =>
{
  return `${place.path}:${place.line}:${place.column}`;
};

// Each further line of a message stands deeper than the line that names it, also where that one is indented itself.
export const indentFurtherLines = (message: string): string =>
{
  return message.replaceAll('\n', '\n    ');
};

const formatAcceptedCause = (cause: CauseOf<'accepted'>): string =>
{
  const { functionNames, isComplete } = cause.assumed;

  if (functionNames.length === 0)
  {
    return isComplete
      ? 'accepted'
      : 'accepted, perhaps on trust in contracts of functions of another language, which the proof system does not name';
  }

  const nameText = functionNames.join(', ');

  return `accepted, on trust in the contracts of functions of another language: ${nameText}${
    isComplete ? '' : ', and perhaps more'
  }`;
};

const formatUnprovedGoal = (goal: UnprovedGoal): string =>
{
  return `${formatSourcePlace(goal.place)} in ${goal.functionName}: ${indentFurtherLines(goal.message)}`;
};

// The count of the goals, then each on a line of its own; the nouns are those the reader of the text knows them by.
export const formatUnprovedGoals = (params: {
  cause: Extract<CauseOf<'refused'>, { kind: 'goals-unproved'; }>;
  singular: string;
  plural: string;
}): string =>
{
  // The registry may answer a count below the goals it lists, which only the schema of a checker refuses.
  const goalCount = Math.max(params.cause.goalCount, params.cause.goals.length);
  const unlistedCount = goalCount - params.cause.goals.length;
  const lines = [
    `${formatCount(goalCount, params.singular, params.plural)}:`,
    ...params.cause.goals.map((goal) => `  ${formatUnprovedGoal(goal)}`),
  ];

  if (unlistedCount > 0)
  {
    lines.push(`  and ${formatCount(unlistedCount, 'more goal', 'more goals')} not listed`);
  }

  return lines.join('\n');
};

const formatRefusedCause = (cause: CauseOf<'refused'>): string =>
{
  switch (cause.kind)
  {
    case 'goals-unproved':
      return `refused, with ${
        formatUnprovedGoals({ cause: cause, singular: 'unproved goal', plural: 'unproved goals' })
      }`;
    case 'source-rejected':
    {
      const placeText = cause.place === null ? '' : ` at ${formatSourcePlace(cause.place)}`;

      return `refused, since the compiler rejects its source${placeText}: ${indentFurtherLines(cause.message)}`;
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
      return `undecided, since the proof system ended without a verdict: ${indentFurtherLines(cause.message)}`;
    case 'not-reached':
      return 'undecided, since the run ended at another package of the project before it decided this one';
  }
};

const formatUncheckableCause = (cause: CauseOf<'uncheckable'>): string =>
{
  switch (cause.kind)
  {
    case 'setting-unsupported':
      return `uncheckable, since the proof system does not check what it declares: ${cause.settings.join(', ')}`;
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

// The answer as the clause that follows the name of the package, for a check on this machine and one of the platform.
// Unproved goals follow it, each on a line of its own.
export const formatCheckAnswer = (answer: ListedCheckAnswer): string =>
{
  if (answer.cause === null)
  {
    return `${answer.state}, for a cause this bell cannot show`;
  }

  switch (answer.state)
  {
    case 'accepted':
      return formatAcceptedCause(answer.cause);
    case 'refused':
      return formatRefusedCause(answer.cause);
    case 'undecided':
      return formatUndecidedCause(answer.cause);
    case 'uncheckable':
      return formatUncheckableCause(answer.cause);
  }
};
