import { describe, expect, it } from 'vitest';

import { buildCommandOptionRows, commandCatalogue, machineFormOptions } from './commands.ts';

describe('buildCommandOptionRows', () =>
{
  it('writes a flag with its default, a switch with its --no- form, and a value option with its value name', () =>
  {
    const rows = buildCommandOptionRows({
      loud: { type: 'boolean', default: false, description: 'Shout.' },
      polite: {
        type: 'boolean',
        default: null,
        description: 'Say please.',
        negatedDescription: 'Say no please, also in CI.',
      },
      salutation: { type: 'string', default: null, valueName: 'word', description: 'The word to greet with.' },
    });

    expect(rows).toEqual([
      { flag: '--loud', description: 'Shout. Default: false.' },
      { flag: '--polite', description: 'Say please.' },
      { flag: '--no-polite', description: 'Say no please, also in CI.' },
      { flag: '--salutation <word>', description: 'The word to greet with.' },
    ]);
  });

  it('writes the short form of a flag in front of its name', () =>
  {
    const rows = buildCommandOptionRows({
      loud: { type: 'boolean', default: false, short: 'l', description: 'Shout.' },
    });

    expect(rows).toEqual([{ flag: '-l, --loud', description: 'Shout. Default: false.' }]);
  });

  it('writes no row for a command without options', () =>
  {
    expect(buildCommandOptionRows({})).toEqual([]);
  });
});

describe('commandCatalogue', () =>
{
  const names = Object.keys(commandCatalogue);
  const firstWords = names.map((name) => name.split(' ')[0]);
  const aliasedCommands = Object.entries(commandCatalogue).flatMap(([name, description]) =>
  {
    return description.alias === null ? [] : [{ name: name, alias: description.alias }];
  });

  it('calls install by the alias i', () =>
  {
    expect(commandCatalogue.install.alias).toBe('i');
  });

  it('says that bell prove exits with 2 only where goals are open and nothing else is wrong', () =>
  {
    expect(commandCatalogue.prove.note).toContain(
      '0 when every package is proved, 2 when goals are open and nothing else is wrong, and 1 for anything else',
    );
  });

  it('says that bell lint exits with 3 only where nothing but warnings on the code is found', () =>
  {
    expect(commandCatalogue.lint.note).toContain(
      '0 when there is no lint, 2 when there is one on a contract or one the project denies, 3 when there are only warnings on the code',
    );
  });

  it('says that a timeout of bell check leaves every package undecided, one with an open goal too', () =>
  {
    expect(commandCatalogue.check.options.timeout.description).toContain(
      'every package is then undecided, also one with an open goal the proof had already reported',
    );
  });

  it('says that bell install --no-frozen-lockfile only replaces an old pin, and sets none where none stood', () =>
  {
    expect(commandCatalogue.install.options['frozen-lockfile'].negatedDescription).toContain(
      'it replaces a pin of that time by the newest release',
    );
  });

  it.each(aliasedCommands)('gives $name the alias $alias of as many words as the name', (aliased) =>
  {
    expect(aliased.alias.split(' ')).toHaveLength(aliased.name.split(' ').length);
  });

  it('names a command for the machine by a command of the project and the flag', () =>
  {
    const flag = ` -${machineFormOptions.global.short}`;
    const machineNames = names.filter((name) => name.endsWith(flag));

    expect(machineNames).toEqual(['add -g', 'ls -g', 'outdated -g', 'update -g', 'remove -g']);
    expect(names).toEqual(expect.arrayContaining(machineNames.map((name) => name.slice(0, -flag.length))));
  });

  it('lists the flag as the first option of each command for the machine, and of no other command', () =>
  {
    const namesWithFlagFirst = Object.entries(commandCatalogue)
      .filter(([, description]) => buildCommandOptionRows(description.options)[0]?.flag === '-g, --global')
      .map(([name]) => name);
    const namesWithFlag = Object.entries(commandCatalogue)
      .filter(([, description]) => 'global' in description.options)
      .map(([name]) => name);

    expect(namesWithFlagFirst).toEqual(['add -g', 'ls -g', 'outdated -g', 'update -g', 'remove -g']);
    expect(namesWithFlag).toEqual(namesWithFlagFirst);
  });

  it.each(aliasedCommands)(
    'gives $name the alias $alias, which no name, first word of a name, or other alias is',
    (aliased) =>
    {
      const otherAliases = aliasedCommands.filter((other) => other.name !== aliased.name).map((other) => other.alias);

      expect(names).not.toContain(aliased.alias);
      expect(firstWords).not.toContain(aliased.alias);
      expect(otherAliases).not.toContain(aliased.alias);
    },
  );
});
