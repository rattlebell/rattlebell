import { describe, expect, it } from 'vitest';

import type { ListedCheckAnswer } from '@rattlebell/contract/checks';
import type { OpenGoal } from '@rattlebell/proof-system/proof-system';

import type { GoalLine } from './answer-text.ts';

import { checkAnswerSchema } from '@rattlebell/contract/checks';

import {
  buildSpecCrateAnswer,
  buildSpecGoalsAnswer,
  specAcceptedAnswer,
  specDetailedGoal,
  specRejectedAnswer,
} from '../testing/proof-system.ts';
import {
  countOpenGoals,
  describeProofAnswer,
  formatCheckAnswer,
  formatSourceMessage,
  formatSourcePlace,
  listNamedGoals,
} from './answer-text.ts';

const place = { path: 'src/lib.rt', line: 12, column: 5 };
const areaGoal = { place: place, functionName: 'geometry::area', message: 'postcondition not satisfied' };
const packageBelow = { name: 'acme__geometry', version: '1.2.0' };

const DETAILED_GOAL_TEXT = 'src/lib.rt:8:6 in midpoint: overflow_add-result : (args.a + args.b) < (2 ^ 32)';
const BREAKING_VALUES_TEXT = 'fails at a = 2147483648, b = 2147483648';

const listProofGoalLines = (goal: OpenGoal, isVerbose = false): GoalLine[] =>
{
  return describeProofAnswer(buildSpecGoalsAnswer([goal]), isVerbose).goalLines;
};

describe('countOpenGoals', () =>
{
  it('counts the goals of every package, those not named among them', () =>
  {
    expect(countOpenGoals([
      buildSpecCrateAnswer('clock', specAcceptedAnswer),
      buildSpecCrateAnswer('geometry', buildSpecGoalsAnswer([areaGoal])),
      buildSpecCrateAnswer('app', buildSpecGoalsAnswer([specDetailedGoal], 5)),
    ])).toBe(6);
  });
});

describe('listNamedGoals', () =>
{
  it('lists the goals with all the proof system says of them', () =>
  {
    expect(listNamedGoals(buildSpecGoalsAnswer([specDetailedGoal, areaGoal], 5))).toEqual([specDetailedGoal, areaGoal]);
  });

  it.each<ListedCheckAnswer>([specAcceptedAnswer, specRejectedAnswer, { state: 'refused', cause: null }])(
    'lists none for the answer %j',
    (answer) =>
    {
      expect(listNamedGoals(answer)).toEqual([]);
    },
  );
});

describe('describeProofAnswer', () =>
{
  it('puts the values that break a goal below it, then each known fact once by its name', () =>
  {
    expect(describeProofAnswer(buildSpecGoalsAnswer([specDetailedGoal]), false)).toEqual({
      clause: '1 open goal',
      goalLines: [{ text: DETAILED_GOAL_TEXT, details: [BREAKING_VALUES_TEXT, 'known: this-call, requires'] }],
    });
  });

  it('gives each fact whole where the reader asks for all, with its line breaks', () =>
  {
    expect(listProofGoalLines(specDetailedGoal, true)).toEqual([{
      text: DETAILED_GOAL_TEXT,
      details: [
        BREAKING_VALUES_TEXT,
        'known: this-call : ThisCall',
        'known: requires : ⟦a ≤ b⟧ where a = args.a, b = args.b',
        'known: requires : { a : ℕ;\n      b : ℕ; }',
      ],
    }]);
  });

  it('says why the values say less, in brackets', () =>
  {
    const brokenBy = { values: [{ name: 'a', value: '7' }], caveat: 'the tactic left out\nfacts' };

    expect(listProofGoalLines({ ...specDetailedGoal, brokenBy: brokenBy, facts: [] })).toEqual([
      { text: DETAILED_GOAL_TEXT, details: ['fails at a = 7 (the tactic left out facts)'] },
    ]);
  });

  it('shows no character nobody sees, and no line break of a value or a name', () =>
  {
    const brokenBy = { values: [{ name: 'a\u202E', value: '7\n8' }], caveat: null };

    const facts = [{ name: 'b\nc', text: 'd\u202E' }];
    const goal: OpenGoal = { ...specDetailedGoal, brokenBy: brokenBy, facts: facts };

    expect(listProofGoalLines(goal)).toEqual([
      { text: DETAILED_GOAL_TEXT, details: ['fails at a = 7 8', 'known: b c'] },
    ]);
    expect(listProofGoalLines(goal, true)).toEqual([
      { text: DETAILED_GOAL_TEXT, details: ['fails at a = 7 8', 'known: b c : d'] },
    ]);
  });

  it.each([false, true])('has no line for what the proof system does not say, with isVerbose %s', (isVerbose) =>
  {
    expect(listProofGoalLines({ ...specDetailedGoal, brokenBy: null, facts: [] }, isVerbose)).toEqual([
      { text: DETAILED_GOAL_TEXT, details: [] },
    ]);
    expect(listProofGoalLines(areaGoal, isVerbose)).toEqual([
      { text: 'src/lib.rt:12:5 in geometry::area: postcondition not satisfied', details: [] },
    ]);
  });

  it('counts at the end the goals not listed', () =>
  {
    expect(describeProofAnswer(buildSpecGoalsAnswer([specDetailedGoal, areaGoal], 5), true).goalLines.at(-1))
      .toEqual({ text: 'and 3 more goals not listed', details: [] });
  });

  it('describes an answer without an open goal as a check does', () =>
  {
    expect(describeProofAnswer({ state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 1 } }, true)).toEqual({
      clause: 'undecided, since the timeout of 1 second stopped the proof',
      goalLines: [],
    });
  });
});

describe('formatSourcePlace', () =>
{
  it('writes the path as one line that nothing in it reorders', () =>
  {
    expect(formatSourcePlace({ ...place, path: 'src/a\u202Eb\nc.rt' })).toBe('src/ab c.rt:12:5');
  });
});

describe('formatSourceMessage', () =>
{
  it('keeps the lines and the tabs of the message, and no character nobody sees', () =>
  {
    expect(formatSourceMessage('unexpected `a\u202Eb`\n\tnear \u009B2J`c`')).toBe('unexpected `ab`\n    \tnear 2J`c`');
  });

  it.each(['\n', '\r\n', '\r', '\v', '\f', '\u0085', '\u2028', '\u2029'])('indents the line behind %j', (lineBreak) =>
  {
    expect(formatSourceMessage(`unexpected${lineBreak}fix`)).toBe('unexpected\n    fix');
  });
});

describe('formatCheckAnswer', () =>
{
  it.each<{ title: string; answer: unknown; text: string; }>([
    {
      title: 'an accepted package that takes nothing on trust',
      answer: {
        state: 'accepted',
        cause: { kind: 'proved', assumed: { functionNames: [], isComplete: true } },
      },
      text: 'accepted',
    },
    {
      title: 'the functions an accepted package takes on trust',
      answer: {
        state: 'accepted',
        cause: { kind: 'proved', assumed: { functionNames: ['clock::now', 'clock::zone'], isComplete: true } },
      },
      text: 'accepted, on trust in the contracts of functions of another language: clock::now, clock::zone',
    },
    {
      title: 'that there may be more functions than the names',
      answer: {
        state: 'accepted',
        cause: { kind: 'proved', assumed: { functionNames: ['clock::now'], isComplete: false } },
      },
      text: 'accepted, on trust in the contracts of functions of another language: clock::now, and perhaps more',
    },
    {
      title: 'that there may be functions where none is named',
      answer: {
        state: 'accepted',
        cause: { kind: 'proved', assumed: { functionNames: [], isComplete: false } },
      },
      text:
        'accepted, perhaps on trust in contracts of functions of another language, which the proof system does not name',
    },
    {
      title: 'a single unproved goal',
      answer: { state: 'refused', cause: { kind: 'goals-unproved', goals: [areaGoal], goalCount: 1 } },
      text: `refused, with 1 unproved goal:
  src/lib.rt:12:5 in geometry::area: postcondition not satisfied`,
    },
    {
      title: 'each unproved goal, one of two lines, and the count of those not listed',
      answer: {
        state: 'refused',
        cause: {
          kind: 'goals-unproved',
          goals: [areaGoal, { ...areaGoal, functionName: 'geometry::scale', message: 'result ≡ x\nwhere x = 1' }],
          goalCount: 5,
        },
      },
      text: `refused, with 5 unproved goals:
  src/lib.rt:12:5 in geometry::area: postcondition not satisfied
  src/lib.rt:12:5 in geometry::scale: result ≡ x
    where x = 1
  and 3 more goals not listed`,
    },
    {
      title: 'the place and the message of a rejected source',
      answer: { state: 'refused', cause: { kind: 'source-rejected', message: 'unexpected token', place: place } },
      text: 'refused, since the compiler rejects its source at src/lib.rt:12:5: unexpected token',
    },
    {
      title: 'the message alone of a source rejected as a whole',
      answer: { state: 'refused', cause: { kind: 'source-rejected', message: 'no root file', place: null } },
      text: 'refused, since the compiler rejects its source: no root file',
    },
    {
      title: 'the refused dependency by its display name',
      answer: { state: 'refused', cause: { kind: 'dependency-refused', ...packageBelow } },
      text: 'refused, since its dependency @acme/geometry 1.2.0 is refused',
    },
    {
      title: 'the timeout',
      answer: { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 7200 } },
      text: 'undecided, since the timeout of 7,200 seconds stopped the proof',
    },
    {
      title: 'why there is no verdict',
      answer: { state: 'undecided', cause: { kind: 'no-verdict', message: 'the prover ran out of memory' } },
      text: 'undecided, since the proof system ended without a verdict: the prover ran out of memory',
    },
    {
      title: 'that the run ended before it decided the package',
      answer: { state: 'undecided', cause: { kind: 'not-reached' } },
      text: 'undecided, since the run ended at another package of the project before it decided this one',
    },
    {
      title: 'the settings no proof system checks',
      answer: { state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: ['axioms', 'include'] } },
      text: 'uncheckable, since it uses what the proof system does not check: axioms, include',
    },
    {
      title: 'the foreign functions a program calls',
      answer: { state: 'uncheckable', cause: { kind: 'foreign-call', functionNames: ['clock::now'] } },
      text: 'uncheckable, since it calls functions of another language: clock::now',
    },
    {
      title: 'a foreign call without a name',
      answer: { state: 'uncheckable', cause: { kind: 'foreign-call', functionNames: [] } },
      text: 'uncheckable, since it calls functions of another language',
    },
    {
      title: 'the uncheckable dependency by its display name',
      answer: { state: 'uncheckable', cause: { kind: 'dependency-uncheckable', ...packageBelow } },
      text: 'uncheckable, since its dependency @acme/geometry 1.2.0 is uncheckable',
    },
  ])('names $title', (testCase) =>
  {
    expect(formatCheckAnswer(checkAnswerSchema.parse(testCase.answer))).toBe(testCase.text);
  });

  it.each<ListedCheckAnswer['state']>(['accepted', 'refused', 'undecided', 'uncheckable'])(
    'says of a package that is %s for a cause it does not know that it cannot show it',
    (state) =>
    {
      expect(formatCheckAnswer({ state: state, cause: null })).toBe(`${state}, for a cause this bell cannot show`);
    },
  );

  it('says nothing of a goal beyond its message', () =>
  {
    expect(formatCheckAnswer(buildSpecGoalsAnswer([specDetailedGoal]))).toBe(`refused, with 1 unproved goal:
  src/lib.rt:8:6 in midpoint: overflow_add-result : (args.a + args.b) < (2 ^ 32)`);
  });

  it('counts the goals it lists where the platform counts fewer', () =>
  {
    const answer: ListedCheckAnswer = {
      state: 'refused',
      cause: { kind: 'goals-unproved', goals: [areaGoal, areaGoal], goalCount: 1 },
    };

    expect(formatCheckAnswer(answer)).toBe(`refused, with 2 unproved goals:
  src/lib.rt:12:5 in geometry::area: postcondition not satisfied
  src/lib.rt:12:5 in geometry::area: postcondition not satisfied`);
  });
});
