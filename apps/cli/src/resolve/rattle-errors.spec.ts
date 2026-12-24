import { describe, expect, it } from 'vitest';

import type { RattleError } from './rattle-errors.ts';

import {
  SPEC_ERRORS_BAZEL_PACKAGE,
  specDerivedGoalText,
  specFalseContractsText,
  specHolesText,
  specTypeErrorText,
  specUnansweredGoalsText,
  specUnknownNameText,
  specUnknownPrefixText,
} from './rattle-errors.fixtures.ts';
import { parseRattleErrors } from './rattle-errors.ts';

const parseSpecErrors = (text: string): RattleError[] =>
{
  return parseRattleErrors(text, SPEC_ERRORS_BAZEL_PACKAGE).errors;
};

describe('parseRattleErrors', () =>
{
  it('reads the goal of each function with its statement and its line', () =>
  {
    const errors = parseSpecErrors(specFalseContractsText);

    expect(errors).toMatchObject([
      {
        kind: 'goals',
        message: "`max` has goals that its tactic doesn't prove",
        place: { path: 'src/lib.rt', line: 2, column: 1 },
        functionName: 'max',
        goals: [
          {
            text: 'returns, line 5 : ⟦result ≡ specs.larger x y⟧ where x = args.x, y = args.y, result = if-x-y.value',
            name: 'returns',
            statement: '⟦result ≡ specs.larger x y⟧ where x = args.x, y = args.y, result = if-x-y.value',
            line: 5,
          },
        ],
      },
      {
        kind: 'goals',
        place: { path: 'src/lib.rt', line: 8, column: 1 },
        functionName: 'half_up',
        goals: [{ name: 'overflow_add-result', statement: '(args.a + 1) < (2 ^ 8)', line: 9 }],
      },
    ]);
  });

  it('reads every goal of a function past what is known between them', () =>
  {
    const [error] = parseSpecErrors(specUnansweredGoalsText);

    expect(error?.kind === 'goals' ? error.goals.map((goal) => [goal.name, goal.line]) : null).toEqual([
      ['loop-x-finite', 17],
      ['overflow_add-count', 19],
      ['returns', 22],
    ]);
  });

  it('takes no line that only looks like a goal', () =>
  {
    const [error] = parseSpecErrors(specDerivedGoalText);

    expect(error?.kind === 'goals' ? error.goals.map((goal) => goal.name) : null).toEqual(['eq-allowed']);
  });

  it('gives a goal without a line that of its function, and none where neither has one', () =>
  {
    const text = `error: \`f\` has goals that proofs/ doesn't answer
 --> spikes/src/lib.rt:3:1
    goal returns : true

error: \`g\` has goals that proofs/ doesn't answer
    goal returns : true
`;

    const errors = parseSpecErrors(text);

    expect(errors.map((error) => error.kind === 'goals' ? error.goals[0]?.line : null)).toEqual([3, null]);
  });

  it('reads the needed type and the place of each hole, a probe included', () =>
  {
    expect(parseSpecErrors(specHolesText)).toMatchObject([
      {
        kind: 'hole',
        neededType: 'known.if-x-y.value ≡ larger known.args.x known.args.y',
        place: { path: 'proofs/Lib.antt', line: 8, column: 21 },
      },
      {
        kind: 'hole',
        neededType: 'known.args.a / 2 + 1 < 256',
        place: { path: 'proofs/Lib.antt', line: 11, column: 37 },
      },
    ]);
  });

  it.each<{ title: string; text: string; error: Partial<RattleError>; }>([
    {
      title: 'a misspelled name',
      text: specUnknownNameText,
      error: {
        kind: 'mistake',
        message: '`lbt` is not in scope',
        place: { path: 'specs/Lib.antt', line: 7, column: 20 },
      },
    },
    {
      title: 'a type error',
      text: specTypeErrorText,
      error: {
        kind: 'mistake',
        message: 'expected `u8`, found `bool`',
        place: { path: 'src/lib.rt', line: 9, column: 13 },
      },
    },
    {
      title: 'an unknown prefix, without a place',
      text: specUnknownPrefixText,
      error: { kind: 'mistake', message: "no function's name starts with `nothing`", place: null },
    },
    {
      title: 'goals it cannot read',
      text: "error: `max` has goals that proofs/ doesn't answer\n --> spikes/src/lib.rt:2:1\n    goals: 3\n",
      error: { kind: 'mistake', place: { path: 'src/lib.rt', line: 2, column: 1 } },
    },
  ])('reads $title as a mistake', (testCase) =>
  {
    const errors = parseSpecErrors(testCase.text);

    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject(testCase.error);
  });

  it.each(["compiler bug: the proof generated for `f` doesn't check", 'internal error: no such local'])(
    'reads "%s" as a fault of the compiler',
    (message) =>
    {
      expect(parseSpecErrors(`error: ${message}\n --> spikes/src/lib.rt:2:1\n`)).toMatchObject([
        { kind: 'compiler-fault', message: message, place: { path: 'src/lib.rt', line: 2, column: 1 } },
      ]);
    },
  );

  it.each<{ title: string; printedPath: string; }>([
    { title: 'the output tree', printedPath: 'bazel-out/k8-fastbuild/bin/spikes/src/lib.rt' },
    { title: 'a folder of the name before the workspace', printedPath: '/home/spikes/ws/spikes/src/lib.rt' },
  ])('reads a place relative to the package past $title', (testCase) =>
  {
    const [error] = parseSpecErrors(`error: no\n --> ${testCase.printedPath}:2:1\n`);

    expect(error?.place).toEqual({ path: 'src/lib.rt', line: 2, column: 1 });
  });

  it.each<{ title: string; placeText: string; }>([
    { title: 'another crate', placeText: 'geometry/src/lib.rt:2:1' },
    { title: 'a file the rules do not read', placeText: 'spikes/BUILD.bazel:2:1' },
    { title: 'the line 0', placeText: 'spikes/src/lib.rt:0:1' },
    { title: 'the column 0', placeText: 'spikes/src/lib.rt:1:0' },
  ])('names no place for $title', (testCase) =>
  {
    const [error] = parseSpecErrors(`error: no\n --> ${testCase.placeText}\n`);

    expect(error?.place).toBeNull();
    expect(error?.text).toBe(`error: no\n --> ${testCase.placeText}`);
  });

  it('places an error in a macro of another crate at its call in the package', () =>
  {
    const [error] = parseSpecErrors(`error: expected \`bool\`, found \`u8\`
  --> library/core/src/macros.rt:12:9
   |
12 |         if !$condition {
   |             ^^^^^^^^^^
note: in the macro call at spikes/src/lib.rt:4:5
  |
4 |     assert!(x);
  |     ^^^^^^^^^^

found 1 error
`);

    expect(error?.place).toEqual({ path: 'src/lib.rt', line: 4, column: 5 });
    expect(error?.text).toContain('\nnote: in the macro call at src/lib.rt:4:5\n');
  });

  it('keeps the whole text of each error, with its paths relative to the package', () =>
  {
    const texts = parseSpecErrors(specHolesText).map((error) => error.text);

    expect(texts.map((text) => `${text}\n\n`).join('')).toBe(
      specHolesText.replaceAll('spikes/proofs/', 'proofs/').replace('found 2 errors\n', ''),
    );
  });

  it.each<{ title: string; text: string; unprintedErrorCount: number; }>([
    {
      title: 'the count of all beyond those printed',
      text: 'error: a\n\nerror: b\n\nfound 7 errors',
      unprintedErrorCount: 5,
    },
    { title: '0 when Rattle printed all', text: specHolesText, unprintedErrorCount: 0 },
    { title: '0 for a text without a count', text: "error: can't read spikes/src/extra.rt\n", unprintedErrorCount: 0 },
  ])('counts as unprinted $title', (testCase) =>
  {
    expect(parseRattleErrors(testCase.text, SPEC_ERRORS_BAZEL_PACKAGE).unprintedErrorCount)
      .toBe(testCase.unprintedErrorCount);
  });

  it.each(['', 'spikes passes its trial.\n', 'Segmentation fault (core dumped)\n'])(
    'answers no error for the text %j',
    (text) =>
    {
      expect(parseRattleErrors(text, SPEC_ERRORS_BAZEL_PACKAGE)).toEqual({ errors: [], unprintedErrorCount: 0 });
    },
  );
});
