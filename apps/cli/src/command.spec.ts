import { describe, expect, it } from 'vitest';

import { findMachineForm, listCommandAliases, listCommandNames } from './command.ts';

describe('findMachineForm', () =>
{
  const machineForm = { name: 'add -g', description: { alias: 'install -g' } };
  const commands = [{ name: 'add', description: { alias: null } }, machineForm];

  it.each([
    { name: 'add', alias: null, found: machineForm },
    { name: 'install', alias: 'i', found: machineForm },
    { name: 'build', alias: null, found: null },
    { name: 'add -g', alias: 'install -g', found: null },
  ])('answers $found for $name', (testCase) =>
  {
    const command = { name: testCase.name, description: { alias: testCase.alias } };

    expect(findMachineForm(command, commands)).toBe(testCase.found);
  });
});

describe('listCommandAliases', () =>
{
  it('answers no alias for a command without an alias', () =>
  {
    expect(listCommandAliases({ description: { alias: null } })).toEqual([]);
  });

  it('answers the alias of a command with an alias', () =>
  {
    expect(listCommandAliases({ description: { alias: 'i' } })).toEqual(['i']);
  });
});

describe('listCommandNames', () =>
{
  it('answers the name alone for a command without an alias', () =>
  {
    expect(listCommandNames({ name: 'install', description: { alias: null } })).toEqual(['install']);
  });

  it('answers the name, then the alias', () =>
  {
    expect(listCommandNames({ name: 'install', description: { alias: 'i' } })).toEqual(['install', 'i']);
  });
});
