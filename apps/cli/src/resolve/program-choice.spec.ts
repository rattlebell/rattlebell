import { describe, expect, it } from 'vitest';

import { packageNameSchema, programNameSchema } from '@rattlebell/contract/names';

import { getSpecError } from '../testing/bell-result.ts';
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
    const run = {
      packageName: packageName,
      programNames: toProgramNames(['http', 'serve']),
      variant: { mode: 'development', target: 'x86_64-linux' },
    } as const;

    expect(chooseProgram({ ...run, wantedName: 'serve' })).toEqual({ success: true, value: 'serve' });
    expect(chooseProgram({ ...run, wantedName: null })).toEqual({ success: true, value: 'http' });
  });

  it.each([
    {
      title: 'names both commands as they were called where there is no program',
      names: [],
      wantedName: null,
      error: {
        code: 'invalid-request',
        message: '@acme/http is a library, so there is no program to run.',
        fix:
          'Run `bell build --release` to compile the library, or `bell run --release` in a project that has a program: at its root, such as src/main.rt, or beside it, such as bins/serve/src/main.rt.',
      },
    },
    {
      title: 'names the programs where the wanted one is none of them',
      names: ['http', 'serve'],
      wantedName: 'server',
      error: {
        code: 'invalid-request',
        message: '@acme/http has no program "server". It has http, serve.',
        fix: 'Name one of them, such as `bell run --release --bin http`.',
      },
    },
    {
      title: 'asks which one where none is named like the package',
      names: ['migrate', 'serve'],
      wantedName: null,
      error: {
        code: 'invalid-request',
        message: '@acme/http has several programs, and none is named like it: migrate, serve.',
        fix: 'Name the one to run, such as `bell run --release --bin migrate`.',
      },
    },
  ])('$title', (testCase) =>
  {
    expect(chooseProgram({
      packageName: packageName,
      programNames: toProgramNames(testCase.names),
      wantedName: testCase.wantedName,
      variant: { mode: 'release', target: 'x86_64-linux' },
    })).toEqual({ success: false, error: testCase.error });
  });

  it.each([
    { title: 'a package without a program', names: [], wantedName: null },
    { title: 'a name no program has', names: ['http', 'serve'], wantedName: 'server' },
    { title: 'several programs', names: ['migrate', 'serve'], wantedName: null },
  ])('names the target in each command of the fix for $title', (testCase) =>
  {
    const { fix } = getSpecError(chooseProgram({
      packageName: packageName,
      programNames: toProgramNames(testCase.names),
      wantedName: testCase.wantedName,
      variant: { mode: 'development', target: 'aarch64-darwin' },
    }));

    expect(fix).toContain('`bell run --target aarch64-darwin');
    expect(fix).not.toMatch(/`bell (?:build|run)(?! --target aarch64-darwin)/u);
  });
});
