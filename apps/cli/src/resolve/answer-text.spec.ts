import { describe, expect, it } from 'vitest';

import type { ListedCheckAnswer } from '@rattlebell/contract/checks';

import { checkAnswerSchema } from '@rattlebell/contract/checks';

import { formatCheckAnswer, formatSourceMessage, formatSourcePlace } from './answer-text.ts';

const place = { path: 'src/lib.rt', line: 12, column: 5 };
const areaGoal = { place: place, functionName: 'geometry::area', message: 'postcondition not satisfied' };
const packageBelow = { name: 'acme__geometry', version: '1.2.0' };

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
