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
