import { describe, expect, it } from 'vitest';

import { getSpecError } from '../testing/bell-result.ts';
import { formatAffectedRanges, parseAffectedRanges } from './affected-ranges.ts';

describe('parseAffectedRanges', () =>
{
  it.each([
    { text: '*', ranges: [{ introduced: null, fixed: null }] },
    { text: '>=1.0.0', ranges: [{ introduced: '1.0.0', fixed: null }] },
    { text: '<1.4.2-rc.1', ranges: [{ introduced: null, fixed: '1.4.2-rc.1' }] },
    { text: '>=1.0.0 <1.4.2', ranges: [{ introduced: '1.0.0', fixed: '1.4.2' }] },
    {
      text: '<0.3.0 || >=1.0.0 <1.4.2 || >=2.0.0',
      ranges: [
        { introduced: null, fixed: '0.3.0' },
        { introduced: '1.0.0', fixed: '1.4.2' },
        { introduced: '2.0.0', fixed: null },
      ],
    },
  ])('reads $text, which formatAffectedRanges writes', ({ text, ranges }) =>
  {
    const parsed = parseAffectedRanges(text);

    expect(parsed).toEqual({ success: true, value: ranges });
    expect(parsed.success ? formatAffectedRanges(parsed.value) : null).toBe(text);
  });

  it('takes blanks around each part, or none around ||', () =>
  {
    expect(parseAffectedRanges('  >=1.0.0   <1.4.2||>=2.0.0  ')).toEqual({
      success: true,
      value: [{ introduced: '1.0.0', fixed: '1.4.2' }, { introduced: '2.0.0', fixed: null }],
    });
  });

  // The schema of the route refuses them with a message of its own.
  it('leaves the order and the overlap of the ranges to the route', () =>
  {
    expect(parseAffectedRanges('>=2.0.0 <1.0.0 || *')).toMatchObject({ success: true });
  });

  it.each([
    '<=1.0.0',
    '>1.0.0',
    '^1.0.0',
    '~1.0.0',
    '=1.0.0',
    '1.0.0',
    '1.x',
    '>=1.x',
    '>=1.0',
    '>=v1.0.0',
    '>= 1.0.0',
    '<2.0.0 >=1.0.0',
    '>=1.0.0<2.0.0',
    '>=1.0.0 <2.0.0 <3.0.0',
    '>=1.0.0 *',
    '>=1.0.0, <2.0.0',
  ])('refuses %s', (text) =>
  {
    expect(getSpecError(parseAffectedRanges(text))).toEqual({
      code: 'invalid-request',
      message: `The option --affected holds "${text}", which is no range of affected versions.`,
      fix:
        'Name the first affected version behind >= and the first fixed one behind <, such as `--affected ">=1.0.0 <1.4.2"`. Leave out the one there is not, write * for every version, and join several ranges by ||.',
    });
  });

  it.each(['', '  ', '>=1.0.0 ||', '|| <1.0.0', '<1.0.0 || || >=2.0.0'])('refuses the empty part of "%s"', (text) =>
  {
    expect(getSpecError(parseAffectedRanges(text))).toMatchObject({
      code: 'invalid-request',
      message: 'The option --affected holds an empty range.',
    });
  });
});
