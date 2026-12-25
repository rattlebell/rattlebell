import { describe, expect, it } from 'vitest';

import type { RattleError } from './rattle-errors.ts';

import {
  SPEC_ERRORS_BAZEL_PACKAGE,
  specDerivedGoalText,
  specFalseContractsText,
  specGoalOfTwoLinesText,
  specHolesText,
  specInvariantHoleText,
  specMissingModuleText,
  specProofSyntaxErrorText,
  specTypeErrorText,
  specUnansweredGoalsText,
  specUnknownClauseNameText,
  specUnknownNameText,
  specUnknownPrefixText,
  specWideHoleText,
  specWideHoleWithNoteText,
  specWrongProofText,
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

  it('gives a goal without a line of its own none', () =>
  {
    const [error] = parseSpecErrors(`error: \`f\` has goals that proofs/ doesn't answer
 --> spikes/src/lib.rt:3:1
    goal returns : true
`);

    expect(error).toMatchObject({ kind: 'goals', goals: [{ name: 'returns', line: null }] });
  });

  it('keeps the line breaks of a goal whose clause holds a comment', () =>
  {
    const statement = `⟦result ≡ specs.larger x y -- the larger one
 + 1⟧ where x = args.x, y = args.y, result = if-x-y.value`;

    expect(parseSpecErrors(specGoalOfTwoLinesText)).toMatchObject([
      { goals: [{ text: `returns, line 8 : ${statement}`, name: 'returns', statement: statement, line: 8 }] },
    ]);
  });

  it.each<{ title: string; goalLines: string[]; statements: string[]; }>([
    {
      title: 'past the brackets in its comments',
      goalLines: ['goal a : ⟦x -- not ⟧', '  y -- nor ⟦', '⟧ where x = ⟦z -- z', ' ⟧', '  -- a hint ⟧'],
      statements: ['⟦x -- not ⟧\n  y -- nor ⟦\n⟧ where x = ⟦z -- z\n ⟧'],
    },
    {
      title: 'and none of the next goal',
      goalLines: ['goal a : ⟦x -- y', ' z⟧', 'goal b : true', '  -- a hint'],
      statements: ['⟦x -- y\n z⟧', 'true'],
    },
    {
      title: 'and the first alone where nothing closes its clause before the next goal',
      goalLines: ['goal a : ⟦x', '  -- a hint', 'goal b : ⟦y⟧'],
      statements: ['⟦x', '⟦y⟧'],
    },
    {
      title: 'and the first alone where nothing closes its clause at all',
      goalLines: ['goal a : ⟦x', '  -- a hint'],
      statements: ['⟦x'],
    },
  ])('reads each line of a goal $title', (testCase) =>
  {
    const goalText = testCase.goalLines.map((line) => `    ${line}\n`).join('');
    const [error] = parseSpecErrors(`error: \`f\` has goals that proofs/ doesn't answer\n${goalText}`);

    expect(error?.kind === 'goals' ? error.goals.map((goal) => goal.statement) : null).toEqual(testCase.statements);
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

  it('reads the needed type of a hole whole, over several lines and on one', () =>
  {
    expect(parseSpecErrors(specWideHoleText)).toMatchObject([
      {
        kind: 'hole',
        neededType: `(first-number : ℕ) →
    Holds first-number →
    (second-number : ℕ) →
    Holds second-number →
    (third-number : ℕ) →
    Holds third-number →
    (fourth-number : ℕ) →
    Holds fourth-number →
      Holds first-number`,
        place: { path: 'proofs/Lib.antt', line: 10, column: 10 },
      },
      {
        kind: 'hole',
        neededType:
          '(second-number : ℕ) → Holds second-number → (third-number : ℕ) → Holds third-number → (fourth-number : ℕ) → Holds fourth-number → ℕ → Holds first-number',
        place: { path: 'proofs/Lib.antt', line: 13, column: 35 },
      },
    ]);
  });

  it('reads the needed type of a hole without the notes on it', () =>
  {
    expect(parseSpecErrors(specWideHoleWithNoteText)).toMatchObject([
      {
        kind: 'hole',
        neededType: `(second-number : ℕ) →
    Holds second-number →
    (third-number : ℕ) →
    Holds third-number →
    (fourth-number : ℕ) →
    Holds fourth-number →
    (fifth-number : ℕ) →
    Holds fifth-number →
      Holds first-number`,
      },
    ]);
  });

  it('reads a needed type on one line without the notes below it', () =>
  {
    const text = `error: this hole needs \`Holds a → Holds b
 --> spikes/proofs/Lib.antt:3:5
  |
3 | f = ?
  |     ^
        (\`a\` and \`b\` are not in scope at this hole)
        (\`_\` is a proof that an \`unfold … in\` gives)\`
    this_target : ThisTarget
`;

    expect(parseSpecErrors(text)).toMatchObject([{ kind: 'hole', neededType: 'Holds a → Holds b' }]);
  });

  it.each([
    { title: 'no line closes it', contextLine: 'this_target : ThisTarget' },
    { title: 'only a line that quotes a term ends with a backtick', contextLine: '`omega h` also reads a term `h`' },
  ])('keeps the first line of a needed type alone where $title', (testCase) =>
  {
    const text = `error: this hole needs \`(a : ℕ) →
 --> spikes/proofs/Lib.antt:3:5
  |
3 | f = ?
  |     ^
        Holds a
    ${testCase.contextLine}
`;

    expect(parseSpecErrors(text)).toMatchObject([{ kind: 'hole', neededType: '(a : ℕ) →' }]);
  });

  it('reads a hole in an invariant', () =>
  {
    expect(parseSpecErrors(specInvariantHoleText)).toMatchObject([
      {
        kind: 'hole',
        neededType: 'Type ?ℓ0',
        place: { path: 'proofs/Invariants.antt', line: 12, column: 102 },
      },
    ]);
  });

  it.each<{ title: string; text: string; error: Partial<RattleError>; }>([
    {
      title: 'a misspelled name in a clause',
      text: specUnknownClauseNameText,
      error: {
        kind: 'mistake',
        message:
          '`specs.lager`: module `Rattle.spikes.specs` has no `lager` that can be named from here (did you mean `larger`?)',
        place: { path: 'src/lib.rt', line: 3, column: 24 },
      },
    },
    {
      title: 'a syntax error in proofs/',
      text: specProofSyntaxErrorText,
      error: {
        kind: 'mistake',
        message: 'expected an expression, found `=`',
        place: { path: 'proofs/Lib.antt', line: 5, column: 21 },
      },
    },
    {
      title: 'a wrong proof',
      text: specWrongProofText,
      error: {
        kind: 'mistake',
        message:
          'expected type `known.args.a / 2 + 1 < 2 ^ 8`, but this has type `known.args.a < 2 ^ 8` — `omega` may prove what is wanted; `omega h` also reads a term `h`',
        place: { path: 'proofs/Lib.antt', line: 11, column: 37 },
      },
    },
    {
      title: 'a missing module file, without a place',
      text: specMissingModuleText,
      error: {
        kind: 'mistake',
        message: "can't read src/extra.rt: No such file or directory (os error 2)",
        place: null,
        text: "error: can't read src/extra.rt: No such file or directory (os error 2)",
      },
    },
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

  it.each([
    "compiler bug: the proof generated for `f` doesn't check",
    'a compiler bug left this term incomplete',
    'a compiler bug left a level without its number',
    "a compiler bug named a level that this definition doesn't take",
    'internal error: no such local',
    "internal error in antt: an internal check of antt's failed while this was being elaborated (no row)",
    'internal error in the compiler of matches: no such row',
    'internal: a fault',
  ])(
    'reads "%s" as a fault of the compiler',
    (message) =>
    {
      expect(parseSpecErrors(`error: ${message}\n --> spikes/src/lib.rt:2:1\n`)).toMatchObject([
        { kind: 'compiler-fault', message: message, place: { path: 'src/lib.rt', line: 2, column: 1 } },
      ]);
    },
  );

  it.each([
    { message: 'internal errors stay `u8`', title: 'a word that only starts like it' },
    { message: 'this is no compiler bug', title: 'the words further in' },
  ])('reads no fault of the compiler in $title', (testCase) =>
  {
    expect(parseSpecErrors(`error: ${testCase.message}\n`)).toMatchObject([{ kind: 'mistake' }]);
  });

  it.each([
    {
      printed: 'the module in spikes/src/a.rt has a second file, which ends in `.rs`; remove one',
      message: 'the module in src/a.rt has a second file, which ends in `.rs`; remove one',
    },
    {
      printed: "a `#[path]` can't lead to a `.rt` file, such as bazel-out/k8-fastbuild/bin/spikes/src/a.rt",
      message: "a `#[path]` can't lead to a `.rt` file, such as src/a.rt",
    },
    {
      printed: "can't read geometry/src/a.rt: No such file or directory (os error 2)",
      message: "can't read geometry/src/a.rt: No such file or directory (os error 2)",
    },
  ])('answers the message "$message" with the paths of the package alone relative to it', (testCase) =>
  {
    expect(parseSpecErrors(`error: ${testCase.printed}\n`)).toMatchObject([
      { message: testCase.message, text: `error: ${testCase.message}` },
    ]);
  });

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
