import type { ChildProcessEnd } from '@rattlebell/child-process/child-process';

import { describe, expect, it } from 'vitest';

import type { ProveResult } from './trial-outcome.ts';

import {
  SPEC_ERRORS_BAZEL_PACKAGE,
  specDerivedGoalText,
  specFalseContractsText,
  specGoalOfTwoLinesText,
  specHolesText,
  specTypeErrorText,
  specUnansweredGoalsText,
  specUnknownNameText,
  specUnknownPrefixText,
} from './rattle-errors.fixtures.ts';
import { getProveExitStatus, isDefaultTacticAdvised, readTrial } from './trial-outcome.ts';

const failedEnd: ChildProcessEnd = { kind: 'exited', exitCode: 1 };
const passedEnd: ChildProcessEnd = { kind: 'exited', exitCode: 0 };

const specPassedResult: ProveResult = { goals: [], mistakes: [], unprintedErrorCount: 0, reports: [] };

const readSpecTrial = (text: string): ProveResult =>
{
  const result = readTrial({ text: text, end: failedEnd, bazelPackage: SPEC_ERRORS_BAZEL_PACKAGE });

  if (result === null)
  {
    throw new Error('The trial of the spec gave no answer.');
  }

  return result;
};

describe('readTrial', () =>
{
  it('names each goal as proofs/ answers it, with its own line', () =>
  {
    const result = readSpecTrial(specFalseContractsText);

    expect(result).toMatchObject({
      goals: [
        {
          kind: 'goal',
          function: 'max',
          name: 'max-returns',
          statement: '⟦result ≡ specs.larger x y⟧ where x = args.x, y = args.y, result = if-x-y.value',
          path: 'src/lib.rt',
          line: 5,
        },
        {
          kind: 'goal',
          function: 'half_up',
          name: 'half_up-overflow_add-result',
          statement: '(args.a + 1) < (2 ^ 8)',
          path: 'src/lib.rt',
          line: 9,
        },
      ],
      mistakes: [],
      unprintedErrorCount: 0,
    });
    expect(result.reports).toHaveLength(2);
    expect(result.reports[0]).toMatch(/^error: `max` has goals .*\n --> src\/lib\.rt:2:1\n/u);
  });

  it('answers each goal of one function, and no line that only looks like one', () =>
  {
    expect(readSpecTrial(specUnansweredGoalsText).goals.map((goal) => goal.line)).toEqual([17, 19, 22]);
    expect(readSpecTrial(specDerivedGoalText).goals).toHaveLength(1);
  });

  it('takes the line of the function for a goal without one', () =>
  {
    const text = `error: \`max\` has goals that proofs/ doesn't answer
 --> spikes/src/lib.rt:2:1
    goal returns : result ≡ x
`;

    expect(readSpecTrial(text).goals).toEqual([
      {
        kind: 'goal',
        function: 'max',
        name: 'max-returns',
        statement: 'result ≡ x',
        path: 'src/lib.rt',
        line: 2,
      },
    ]);
  });

  it('answers the whole statement of a goal that a comment breaks over two lines', () =>
  {
    expect(readSpecTrial(specGoalOfTwoLinesText).goals).toMatchObject([
      {
        name: 'max-returns',
        statement: `⟦result ≡ specs.larger x y -- the larger one
 + 1⟧ where x = args.x, y = args.y, result = if-x-y.value`,
        line: 8,
      },
    ]);
  });

  it('answers each hole with the type it needs and its place', () =>
  {
    expect(readSpecTrial(specHolesText).goals).toEqual([
      {
        kind: 'hole',
        statement: 'known.if-x-y.value ≡ larger known.args.x known.args.y',
        path: 'proofs/Lib.antt',
        line: 8,
        column: 21,
      },
      { kind: 'hole', statement: 'known.args.a / 2 + 1 < 256', path: 'proofs/Lib.antt', line: 11, column: 37 },
    ]);
  });

  it.each([
    {
      title: 'a misspelled name',
      text: specUnknownNameText,
      mistake: { message: '`lbt` is not in scope', place: { path: 'specs/Lib.antt', line: 7, column: 20 } },
    },
    {
      title: 'a type error',
      text: specTypeErrorText,
      mistake: { message: 'expected `u8`, found `bool`', place: { path: 'src/lib.rt', line: 9, column: 13 } },
    },
    {
      title: 'an unknown prefix',
      text: specUnknownPrefixText,
      mistake: { message: "no function's name starts with `nothing`", place: null },
    },
    {
      title: 'a bug of the compiler',
      text: 'error: compiler bug: no such local\n',
      mistake: { message: 'compiler bug: no such local', place: null },
    },
    {
      title: 'a goal without a place in the package',
      text: "error: `max` has goals that proofs/ doesn't answer\n    goal returns, line 5 : result ≡ x\n",
      mistake: { message: "`max` has goals that proofs/ doesn't answer", place: null },
    },
    {
      title: 'a hole without a place in the package',
      text: 'error: this hole needs `Type`\n',
      mistake: { message: 'this hole needs `Type`', place: null },
    },
  ])('answers $title as a mistake', (testCase) =>
  {
    const result = readSpecTrial(testCase.text);

    expect(result.goals).toEqual([]);
    expect(result.mistakes).toEqual([testCase.mistake]);
    expect(result.reports).toHaveLength(1);
  });

  it('counts the errors Rattle left unprinted', () =>
  {
    expect(readSpecTrial('error: one\n\nfound 101 errors\n').unprintedErrorCount).toBe(100);
  });

  it('answers an empty result for a trial that passed', () =>
  {
    expect(readTrial({ text: '', end: passedEnd, bazelPackage: SPEC_ERRORS_BAZEL_PACKAGE })).toEqual(specPassedResult);
  });

  it.each<{ title: string; text: string; end: ChildProcessEnd; }>([
    { title: 'failed without an error of Rattle', text: 'cd: No such file or directory', end: failedEnd },
    { title: 'crashed', text: specUnknownNameText, end: { kind: 'exited', exitCode: 139 } },
    { title: 'was killed', text: specUnknownNameText, end: { kind: 'killed', signal: 'SIGKILL' } },
  ])('answers null for a trial that $title', (testCase) =>
  {
    expect(readTrial({ text: testCase.text, end: testCase.end, bazelPackage: SPEC_ERRORS_BAZEL_PACKAGE })).toBeNull();
  });
});

describe('isDefaultTacticAdvised', () =>
{
  it.each([
    { title: 'goals no tactic tried', text: specUnansweredGoalsText, isAdvised: true },
    { title: 'goals a tactic did not prove', text: specFalseContractsText, isAdvised: false },
  ])('answers $isAdvised for $title', (testCase) =>
  {
    expect(isDefaultTacticAdvised(readSpecTrial(testCase.text))).toBe(testCase.isAdvised);
  });
});

describe('getProveExitStatus', () =>
{
  it.each([
    { title: 'nothing open', result: specPassedResult, exitStatus: 0 },
    { title: 'open goals', result: readSpecTrial(specFalseContractsText), exitStatus: 2 },
    { title: 'holes', result: readSpecTrial(specHolesText), exitStatus: 2 },
    { title: 'a mistake', result: readSpecTrial(specUnknownNameText), exitStatus: 1 },
    {
      title: 'a mistake beside open goals',
      result: readSpecTrial(`${specHolesText.replace('found 2 errors\n', '')}${specUnknownNameText}`),
      exitStatus: 1,
    },
  ])('answers $exitStatus for $title', (testCase) =>
  {
    expect(getProveExitStatus(testCase.result)).toBe(testCase.exitStatus);
  });
});
