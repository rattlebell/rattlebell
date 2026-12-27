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
  it.each([
    {
      title: 'the program a person named before the one named like the package',
      names: ['http', 'serve'],
      wantedName: 'serve',
      choice: { kind: 'chosen', name: 'serve' },
    },
    {
      title: 'the one named like the package where nobody named one',
      names: ['http', 'serve'],
      wantedName: null,
      choice: { kind: 'chosen', name: 'http' },
    },
    {
      title: 'that there is none, whatever a person named',
      names: [],
      wantedName: 'serve',
      choice: { kind: 'no-program' },
    },
    {
      title: 'the names where the wanted one is none of them, also of the only program',
      names: ['http'],
      wantedName: 'server',
      choice: { kind: 'unknown-name', wantedName: 'server', programNames: ['http'] },
    },
    {
      title: 'the names where none is named like the package',
      names: ['migrate', 'serve'],
      wantedName: null,
      choice: { kind: 'several', programNames: ['migrate', 'serve'] },
    },
  ])('answers $title', (testCase) =>
  {
    expect(chooseProgram({
      packageName: packageName,
      programNames: toProgramNames(testCase.names),
      wantedName: testCase.wantedName,
    })).toEqual(testCase.choice);
  });
});
