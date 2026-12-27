import { describe, expect, it } from 'vitest';

import { buildCommandOptionRows, commandCatalogue } from './commands.ts';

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

  it('hands the program of bell x everything behind the name of the package', () =>
  {
    expect(commandCatalogue.x.programArgumentsStart).toBe('first-argument');
    expect(commandCatalogue.x.note).toContain('reaches the program unread, also --help and --');
  });

  it('says that bell prove exits with 2 only where goals are open and nothing else is wrong', () =>
  {
    expect(commandCatalogue.prove.note).toContain(
      '0 when every package is proved, 2 when goals are open and nothing else is wrong, and 1 for anything else',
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

  it.each(aliasedCommands)('gives $name the alias $alias of one word, for a name of one word', (aliased) =>
  {
    expect(aliased.alias).toMatch(/^\S+$/u);
    expect(aliased.name).toMatch(/^\S+$/u);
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
