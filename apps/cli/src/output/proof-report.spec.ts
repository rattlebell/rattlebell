import { describe, expect, it } from 'vitest';

import type { OpenGoal } from '@rattlebell/proof-system/proof-system';

import { describeProofAnswer } from '../resolve/answer-text.ts';
import { drawSpecPerson } from '../testing/drawn-output.ts';
import { buildSpecCrateAnswer, buildSpecGoalsAnswer, specOpenGoal } from '../testing/proof-system.ts';
import { listPersonPackageBlocks } from './proof-report.ts';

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
