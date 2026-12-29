import { describe, expect, it } from 'vitest';

import type { DetailedAnswer, OpenGoal } from '@rattlebell/proof-system/proof-system';

import type { AnswerDescription } from '../resolve/answer-text.ts';

import { describeProofAnswer } from '../resolve/answer-text.ts';
import { drawSpecPerson, drawSpecPlain } from '../testing/drawn-output.ts';
import { buildSpecCrateAnswer, buildSpecGoalsAnswer, specOpenGoal } from '../testing/proof-system.ts';
import { listPackageLines, listPersonPackageBlocks } from './proof-report.ts';

const FACT_NAMES = ['this-call', 'args', 'ranges', 'loop-step', 'ranges-loop-step', 'loop-step-test', 'step'];

describe('listPersonPackageBlocks', () =>
{
  it('gives what is known of a goal so that it wraps at the width of the terminal, below its first line', () =>
  {
    const goal: OpenGoal = { ...specOpenGoal, facts: FACT_NAMES.map((name) => ({ name: name, text: 'ThisCall' })) };
    const blocks = listPersonPackageBlocks({
      packages: [buildSpecCrateAnswer('app', buildSpecGoalsAnswer([goal]))],
      describeAnswer: (described) => describeProofAnswer(described, false),
      isVerbose: false,
    });
    const text = drawSpecPerson(() => blocks, { columns: 80 });

    expect(text.split('\n').filter((line) => line.length > 79)).toEqual([]);
    expect(text).toContain(`
      known: this-call, args, ranges, loop-step, ranges-loop-step,
      loop-step-test, step
`);
  });
});

describe('the lines of a fact', () =>
{
  const goal: OpenGoal = { ...specOpenGoal, facts: [{ name: 'join', text: '{ a : ℕ;\n-- one way\nb : ℕ; }' }] };
  const packages = [buildSpecCrateAnswer('app', buildSpecGoalsAnswer([goal]))];
  const describeAnswer = (answer: DetailedAnswer): AnswerDescription =>
  {
    return describeProofAnswer(answer, true);
  };

  it('keep a comment from swallowing the line behind it, each deeper than the first, for a person', () =>
  {
    const text = drawSpecPerson(() =>
    {
      return listPersonPackageBlocks({ packages: packages, describeAnswer: describeAnswer, isVerbose: true });
    });

    expect(text).toContain(`
    src/lib.rt:3:7 in scale: returns : ⟦result ≡ x + x + 1⟧ where x = args.x
      known: join : { a : ℕ;
          -- one way
          b : ℕ; }
`);
  });

  it('keep a comment from swallowing the line behind it, each deeper than the first, in the plain form', () =>
  {
    expect(drawSpecPlain(() => listPackageLines(packages, describeAnswer))).toBe(`app 1.0.0: 1 open goal:
  src/lib.rt:3:7 in scale: returns : ⟦result ≡ x + x + 1⟧ where x = args.x
    known: join : { a : ℕ;
        -- one way
        b : ℕ; }
`);
  });
});
