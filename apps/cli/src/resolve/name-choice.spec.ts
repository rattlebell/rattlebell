import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import { chooseNamed, formatClosestNameFix } from './name-choice.ts';

describe('formatClosestNameFix', () =>
{
  it.each([
    {
      title: 'the call of the closest name with its clause',
      wantedName: 'serv',
      fix: 'Run `bell spec serve`, the closest name, with the same arguments.',
    },
    {
      title: 'the first call without the clause where no name is close',
      wantedName: 'x',
      fix: 'Name one of them, such as `bell spec migrate`.',
    },
  ])('answers $title', ({ wantedName, fix }) =>
  {
    expect(formatClosestNameFix({
      wantedName: wantedName,
      calls: [
        { name: 'migrate', callText: 'bell spec migrate' },
        { name: 'serve', callText: 'bell spec serve' },
      ],
      closestCallClause: ', with the same arguments',
    })).toBe(fix);
  });
});

describe('chooseNamed', () =>
{
  const choose = (wantedName: string): BellResult<'migrate' | 'serve'> =>
  {
    return chooseNamed({
      wantedName: wantedName,
      names: ['migrate', 'serve'],
      messageStart: 'The project has no program',
      formatCall: (name) => `bell spec ${name}`,
      closestCallClause: '',
      unknownNameCode: 'program-not-found',
    });
  };

  it('answers the name a person typed', () =>
  {
    expect(choose('serve')).toEqual({ success: true, value: 'serve' });
  });

  it('lists the names for one that is none of them, and leads to the closest', () =>
  {
    expect(choose('serv')).toEqual({
      success: false,
      error: {
        code: 'program-not-found',
        message: 'The project has no program "serv". It has migrate, serve.',
        fix: 'Run `bell spec serve`, the closest name.',
      },
    });
  });
});
