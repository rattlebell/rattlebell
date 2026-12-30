import type { ListedTest, TestAnswer, TestFailure } from '@rattlebell/contract/test-command';

import { removeUnseenCharacters, toOneLine } from '@rattlebell/contract/foreign-text';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { cutMessage } from '@rattlebell/contract/reported-text';

import type { TestCase } from './test-plan.ts';

import { localPlace } from './project-problem.ts';
import { testCaseIdOf } from './test-plan.ts';

const originOf = (test: ListedTest): string =>
{
  const { target } = test;

  return target.kind === 'internal-crate' ? `crates/${target.name}` : target.kind;
};

export const describeTestCase = (entry: TestCase): string =>
{
  if (entry.tests.some((test) => test.target.kind === 'internal-crate'))
  {
    return entry.tests.map(originOf).join(', ');
  }

  return entry.tests.length > 1 ? `${entry.tests.length} tests` : '';
};

export const describeTestFailure = (
  projectName: string,
  failure: TestFailure,
): Pick<TestFailure, 'message' | 'place'> =>
{
  const { crateName, place } = failure;
  const message = removeUnseenCharacters(cutMessage(failure.message));

  if (crateName === projectName)
  {
    return { message: message, place: localPlace(place) };
  }

  // A failure in a dependency can name the very same path as a file of this project.
  const name = formatPackageDisplayName(crateName);
  const source = place === null ? name : `${name} ${toOneLine(place.path)}:${place.line}:${place.column}`;

  return { message: `${source}: ${message}`, place: null };
};

export type CaseAnswer = {
  id: string;
  failures: TestFailure[];
  reasons: string[];
  passed: boolean;
};

const listOrigins = (tests: ListedTest[]): string =>
{
  return JSON.stringify(tests.map(originOf).toSorted());
};

// The disk may have changed between discovery and the run. Never give an old item a verdict from a different test,
// including where one internal crate has taken the place of another for the same name.
export const matchTestAnswers = (cases: TestCase[], answers: TestAnswer[]): CaseAnswer[] =>
{
  const byId = Map.groupBy(answers, testCaseIdOf);
  const changed = 'The tests have changed since discovery. Refresh the tests and run them again.';

  if (byId.size !== cases.length)
  {
    throw new Error(changed);
  }

  return cases.map((entry) =>
  {
    const matches = byId.get(entry.id);

    if (matches === undefined || listOrigins(matches) !== listOrigins(entry.tests))
    {
      throw new Error(changed);
    }

    return {
      id: entry.id,
      failures: matches.flatMap((test) => test.outcome === 'failed' ? [test.failure] : []),
      reasons: matches.flatMap((test) => test.outcome === 'left-out' ? [test.reason ?? 'Ignored'] : []),
      passed: matches.some((test) => test.outcome === 'passed'),
    };
  });
};
