import type { FunctionStrength, StrengthResult } from '@rattlebell/contract/strength-command';

import { packageNameSchema } from '@rattlebell/contract/names';
import { describe, expect, it } from 'vitest';

import { describeStrength } from './project-strength.ts';

const place = { path: 'crates/net/src/lib.rt', line: 7, column: 1 };

const fixed: FunctionStrength = { name: 'twice', verdict: 'fixed', total: true, markedLoose: null, place: place };
const loose: FunctionStrength = {
  ...fixed,
  name: 'Byte::next',
  verdict: 'loose',
  witness: { inputs: 'v = 0', first: 'result = 1', second: 'result = 0' },
};
const open: FunctionStrength = { ...fixed, name: 'act', verdict: 'open', reason: 'returns nothing' };

const resultOf = (...functions: FunctionStrength[]): StrengthResult =>
{
  return { functions: functions, projectName: packageNameSchema.parse('app'), projectFolder: '/project' };
};

describe('describeStrength', () =>
{
  it('shows a checked pair of results and skips fixed and deliberately loose contracts', () =>
  {
    expect(describeStrength(resultOf(fixed, loose, { ...loose, markedLoose: 'either representation' }))).toEqual([{
      code: 'loose-contract',
      message: 'The contract of Byte::next allows both outcomes with v = 0.\nresult = 1\nresult = 0',
      place: place,
      isError: false,
    }]);
  });

  it('names a choice without arguments and keeps each outcome on one line', () =>
  {
    const fn = { ...loose, witness: { inputs: '', first: 'result =\ntrue', second: 'result = false' } };
    const [problem] = describeStrength(resultOf(fn));

    expect(problem?.message).toContain('no inputs');
    expect(problem?.message.split('\n')).toHaveLength(3);
  });

  it('explains an open question even when a choice was expected', () =>
  {
    expect(describeStrength(resultOf({ ...open, markedLoose: 'left open' }))).toEqual([{
      code: 'open-contract',
      message: 'The compiler could not decide whether act has a fixed outcome.\nreturns nothing',
      place: place,
      isError: false,
    }]);
  });

  it('keeps an empty run and findings outside the project in Output', () =>
  {
    expect(describeStrength(resultOf())).toMatchObject([{ code: 'no-functions', place: null }]);
    const entry = { ...loose, place: { ...place, path: '../lib.rt' } };

    expect(describeStrength(resultOf(entry))).toMatchObject([{ code: 'loose-contract', place: null }]);
  });
});
