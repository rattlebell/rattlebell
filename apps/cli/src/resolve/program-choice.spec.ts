import { describe, expect, it } from 'vitest';

import { packageNameSchema, programNameSchema } from '@rattlebell/contract/names';

import { chooseProgram, findDefaultProgramName } from './program-choice.ts';

const packageName = packageNameSchema.parse('acme__http');

const toProgramNames = (names: string[]): Parameters<typeof findDefaultProgramName>[0]['programNames'] =>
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
  it('takes the program a person named before the one named like the package', () =>
  {
    const programNames = toProgramNames(['http', 'serve']);

    expect(chooseProgram({ packageName: packageName, programNames: programNames, wantedName: 'serve' }))
      .toEqual({ success: true, value: 'serve' });
    expect(chooseProgram({ packageName: packageName, programNames: programNames, wantedName: null }))
      .toEqual({ success: true, value: 'http' });
  });

  it.each([
    {
      title: 'names the programs where the wanted one is none of them',
      names: ['http', 'serve'],
      wantedName: 'server',
      error: {
        code: 'invalid-request',
        message: '@acme/http has no program "server". It has http, serve.',
        fix: 'Name one of them, such as `bell run --bin http`.',
      },
    },
    {
      title: 'asks which one where none is named like the package',
      names: ['migrate', 'serve'],
      wantedName: null,
      error: {
        code: 'invalid-request',
        message: '@acme/http has several programs, and none is named like it: migrate, serve.',
        fix: 'Name the one to run, such as `bell run --bin migrate`.',
      },
    },
  ])('$title', (testCase) =>
  {
    expect(chooseProgram({
      packageName: packageName,
      programNames: toProgramNames(testCase.names),
      wantedName: testCase.wantedName,
    })).toEqual({ success: false, error: testCase.error });
  });
});
