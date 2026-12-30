import type { SourcePlace } from '@rattlebell/contract/checks';
import type { OpenGoal, ProveCommandResult } from '@rattlebell/contract/proof-command';

import { removeUnseenCharacters, toOneLine } from '@rattlebell/contract/foreign-text';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { cutMessage } from '@rattlebell/contract/reported-text';

import type { ProjectProblem } from './project-problem.ts';

import { localPlace } from './project-problem.ts';

const describeGoal = (goal: OpenGoal): string =>
{
  const lines = [`Open goal in ${toOneLine(goal.functionName)}`, goal.message];

  if (goal.brokenBy !== undefined && goal.brokenBy !== null)
  {
    const { values, caveat } = goal.brokenBy;
    const assignments = values.map(({ name, value }) => `${toOneLine(name)} = ${toOneLine(value)}`);

    // Such values can be out of reach on every execution of the program.
    lines.push(`The proof cannot rule out ${assignments.join(', ')}.${caveat === null ? '' : ` ${caveat}`}`);
  }

  if (goal.facts !== undefined && goal.facts.length > 0)
  {
    const names = new Set(goal.facts.map(({ name }) => toOneLine(name)));
    lines.push(`Known facts include ${[...names].join(', ')}.`);
  }

  return lines.join('\n');
};

const problem = (code: string, message: string, place: SourcePlace | null = null): ProjectProblem =>
{
  return { code: code, message: removeUnseenCharacters(cutMessage(message)), place: place, isError: true };
};

const describePackage = (entry: ProveCommandResult['packages'][number], isProject: boolean): ProjectProblem[] =>
{
  const name = formatPackageVersionDisplayName(entry.name, entry.version);
  const { cause } = entry.answer;
  const note = (text: string) => problem(cause.kind, `${name} • ${text}`);

  const atSource = (code: string, message: string, place: SourcePlace | null) =>
  {
    const local = isProject ? localPlace(place) : null;

    if (local !== null)
    {
      return problem(code, message, local);
    }

    // Only the project has paths relative to this workspace folder.
    const location = place === null ? '' : ` ${toOneLine(place.path)}:${place.line}:${place.column}`;

    return problem(code, `${name}${location} • ${message}`);
  };

  switch (cause.kind)
  {
    case 'proved':
    {
      const { functionNames, isComplete } = cause.assumed;

      if (functionNames.length === 0 && isComplete)
      {
        return [];
      }

      const named = functionNames.length === 0 ? '' : ` Assumed contracts include ${functionNames.join(', ')}.`;
      const missing = isComplete ? '' : ' The list may be incomplete.';

      return [note(`This proof takes contracts on trust.${named}${missing}`)];
    }
    case 'goals-unproved':
    {
      const problems = cause.goals.map((goal) => atSource('open-goal', describeGoal(goal), goal.place));

      if (cause.goals.length < cause.goalCount)
      {
        problems.push(note(`The proof lists ${cause.goals.length} of ${cause.goalCount} open goals.`));
      }

      return problems;
    }
    case 'source-rejected':
      return [atSource(cause.kind, cause.message, cause.place)];
    case 'dependency-refused':
    case 'dependency-uncheckable':
      return [
        note(
          `The proof could not finish because its dependency ${
            formatPackageVersionDisplayName(cause.name, cause.version)
          } was ${cause.kind === 'dependency-refused' ? 'refused' : 'uncheckable'}.`,
        ),
      ];
    case 'no-verdict':
      return [note(`The proof ended without a verdict. ${cause.message}`)];
    case 'timed-out':
      return [
        note(`The proof timed out after ${cause.timeoutSeconds} ${cause.timeoutSeconds === 1 ? 'second' : 'seconds'}.`),
      ];
    case 'not-reached':
      return [note('The proof did not reach this package.')];
    case 'setting-unsupported':
      return [note(`The proof system cannot check ${cause.settings.join(', ')}.`)];
    case 'foreign-call':
      return [note(
        cause.functionNames.length === 0
          ? 'The proof cannot check calls to another language.'
          : `The proof cannot check calls to ${cause.functionNames.join(', ')}.`,
      )];
  }
};

// Both commands list packages in dependency order. A check gives the same goals without the details of an attempt.
export const describeProof = (result: ProveCommandResult): ProjectProblem[] =>
{
  const { packages, truncatedErrors } = result;
  const problems = packages.flatMap((entry, index) => describePackage(entry, index === packages.length - 1));

  if (truncatedErrors !== undefined)
  {
    const { found, listed } = truncatedErrors;
    const count = listed === null ? 'only some' : String(listed);

    problems.push(
      problem('truncated-errors', `The compiler listed ${count} of ${found} errors. More goals may be open.`),
    );
  }

  return problems;
};
