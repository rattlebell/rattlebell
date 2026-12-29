import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { ProgramName } from '@rattlebell/contract/names';

import { packageNameSchema, programNameSchema } from '@rattlebell/contract/names';

import { chooseProgram, findDefaultProgramName } from './program-choice.ts';

const packageName = packageNameSchema.parse('acme__http');

const toProgramNames = (names: string[]): ProgramName[] =>
{
  return names.map((name) => programNameSchema.parse(name));
};

describe('findDefaultProgramName', () =>
{
  it.each([
    { title: 'the only one', names: ['serve'], expected: 'serve' },
    { title: 'the one named like the package', names: ['http', 'serve'], expected: 'http' },
    { title: 'none among several of other names', names: ['migrate', 'serve'], expected: null },
    { title: 'none of a package without one', names: [], expected: null },
  ])('answers $title', (testCase) =>
  {
    expect(findDefaultProgramName({ packageName: packageName, programNames: toProgramNames(testCase.names) }))
      .toBe(testCase.expected);
  });
});

describe('chooseProgram', () =>
{
  const choose = (names: [string, ...string[]], wantedName: string | null): BellResult<ProgramName> =>
  {
    const [firstName, ...otherNames] = names;

    return chooseProgram({
      packageName: packageName,
      programNames: [programNameSchema.parse(firstName), ...toProgramNames(otherNames)],
      wantedName: wantedName,
      packageText: '@acme/http 1.2.0',
      formatCall: (programName) => `bell spec ${programName}`,
      keptArgumentsClause: ', with the same arguments',
      unknownNameCode: 'program-not-found',
    });
  };

  it('takes the program a person named before the one named like the package', () =>
  {
    expect(choose(['http', 'serve'], 'serve')).toEqual({ success: true, value: 'serve' });
  });

  it('takes the one named like the package where nobody named one', () =>
  {
    expect(choose(['http', 'serve'], null)).toEqual({ success: true, value: 'http' });
  });

  it('refuses a name no program has with the code of the command, also beside the only program', () =>
  {
    expect(choose(['http'], 'server')).toEqual({
      success: false,
      error: {
        code: 'program-not-found',
        message: '@acme/http 1.2.0 has no program "server". It has http.',
        fix: 'Name one of them, such as `bell spec http`.',
      },
    });
  });

  it('leads to the closest program, and says that the arguments stay', () =>
  {
    expect(choose(['http', 'serve'], 'server')).toMatchObject({
      success: false,
      error: { fix: 'Run `bell spec serve`, the closest name, with the same arguments.' },
    });
  });

  it('asks for a name among several of which none is named like the package', () =>
  {
    expect(choose(['migrate', 'serve'], null)).toEqual({
      success: false,
      error: {
        code: 'invalid-request',
        message: '@acme/http 1.2.0 has several programs, and none is named like it: migrate, serve.',
        fix: 'Name the one to run, such as `bell spec migrate`.',
      },
    });
  });
});
